'use strict';
const fsp = require('fs').promises;
const { mt } = require('./strings');
const path = require('path');
const zlib = require('zlib');
const { runBackup, purge, defaultFree, replicate, clearStore, Store } = require('../engine');

const GIB = 1024 ** 3;
const PURGE_EVERY_MS = 6 * 3600e3;
const PROBE_MS = 5000; // détection du branchement / débranchement de la clé (un simple stat)
const SETTLE_AFTER_PLUG_MS = 3000; // laisse Windows finir de monter le volume
const RELOCATE_EVERY_MS = 5000; // balayage des lettres par numéro de série : quelques stat, sans PowerShell
const NET_TIMEOUT_MS = 6000; // un partage injoignable peut faire attendre Windows longtemps : on abandonne vite
const SPOOL_MIN_FREE = 2 * GIB; // en dessous, le dépôt d'attente passe sur le support externe désigné
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Lance les sauvegardes automatiques : à intervalle régulier, et dès que
 * le support (clé USB) redevient disponible.
 */
class Scheduler {
  constructor({ config, onProgress, onDone, onState, onPurged, prepare, spoolDir }) {
    this.prepare = prepare;
    this.spoolDir = spoolDir || path.join(require('os').tmpdir(), 'Backin-Time-attente');
    this.baselineFile = path.join(this.spoolDir, 'baseline.json.gz');
    this.pending = 0;
    this.config = config;
    this.onProgress = onProgress;
    this.onDone = onDone;
    this.onState = onState;
    this.onPurged = onPurged;
    this.lastPurge = 0;
    this.running = false;
    this.lastAttempt = 0;
    this.wasOnline = null;
    this.timer = null;
  }

  start() {
    this.stop();
    this.timer = setInterval(() => this.tick().catch(() => {}), PROBE_MS);
    setTimeout(() => this.tick().catch(() => {}), 3_000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  usbConfigured() { return !!this.config.get().destPath; }
  netConfigured() { const c = this.config.get(); return !!(c.netEnabled && c.netPath); }

  /** Dépôt sur le chemin réseau (aucun droit NTFS à y poser). */
  netStore() {
    const c = this.config.get();
    Store.netDests.add(path.resolve(c.netPath).toLowerCase());
    return new Store(c.netPath);
  }

  /** 'ok' | 'absent' : le partage répond-il ? (délai limité : un réseau perdu ne doit rien figer) */
  async netStatus() {
    if (!this.netConfigured()) return 'absent';
    const p = this.config.get().netPath;
    return Promise.race([
      fsp.stat(p).then((st) => (st.isDirectory() ? 'ok' : 'absent'), () => 'absent'),
      sleep(NET_TIMEOUT_MS).then(() => 'absent'),
    ]);
  }

  async usbOk() { return this.usbConfigured() && (await this.status()) === 'ok'; }

  /** Dépôt à consulter (restauration, liste) : la clé si elle est là, sinon le réseau. '' si aucun. */
  async activeDest() {
    const c = this.config.get();
    if (await this.usbOk()) return c.destPath;
    if ((await this.netStatus()) === 'ok') return c.netPath;
    return '';
  }

  async online() {
    return (await this.activeDest()) !== '';
  }

  /** Dépôts d'attente possibles : dossier local, puis support externe désigné (si le disque interne manque de place). */
  spoolStores() {
    const c = this.config.get();
    const dirs = [this.spoolDir, ...(c.spoolPath ? [path.join(c.spoolPath, 'Backin-Time-attente')] : [])];
    return dirs.map((d) => { Store.netDests.add(path.resolve(d).toLowerCase()); return new Store(d); });
  }

  /** Dépôt d'attente à utiliser pour la prochaine sauvegarde. */
  async chooseSpool() {
    const [local, ext] = this.spoolStores();
    if (!ext) return local;
    for (const st of [local, ext]) if ((await st.listSnapshots().catch(() => [])).length) return st; // on continue là où l'attente a commencé
    const free = async (st) => { try { await fsp.mkdir(st.dest, { recursive: true }); return (await defaultFree(st.dest)).free; } catch { return -1; } };
    const f = await free(local);
    if (f >= SPOOL_MIN_FREE) return local;
    const g = await free(ext);
    return g > f ? ext : local;
  }

  async countPending() {
    let n = 0;
    for (const st of this.spoolStores()) n += (await st.listSnapshots().catch(() => [])).length;
    this.pending = n;
    return n;
  }

  async saveBaseline(store) {
    try {
      const [m] = await store.listSnapshots();
      if (!m) return;
      const gz = zlib.gzipSync(Buffer.from(JSON.stringify(await store.loadManifest(m.id))));
      await fsp.mkdir(this.spoolDir, { recursive: true });
      await fsp.writeFile(this.baselineFile + '.tmp', gz);
      await fsp.rename(this.baselineFile + '.tmp', this.baselineFile);
    } catch { /* la base de comparaison est facultative */ }
  }

  async loadBaseline() {
    try { return JSON.parse(zlib.gunzipSync(await fsp.readFile(this.baselineFile)).toString('utf8')); } catch { return null; }
  }

  /**
   * Remet les dépôts à niveau : sauvegardes mises en attente → dépôts disponibles, puis clé ↔ réseau
   * (seuls les instantanés plus récents que le dernier du dépôt cible sont copiés).
   */
  async reconcile(usbOk, netOk) {
    const targets = [];
    const c = this.config.get();
    if (usbOk) targets.push(new Store(c.destPath));
    if (netOk) targets.push(this.netStore());
    if (!targets.length) return;
    const onProgress = (p) => this.onProgress && this.onProgress(p);
    try {
      for (const sp of this.spoolStores()) {
        if (!(await sp.listSnapshots().catch(() => [])).length) continue;
        onProgress({ phase: 'sync', done: 0, total: 0 });
        for (const t of targets) await replicate({ from: sp, to: t, onProgress });
        await clearStore(sp);
        await this.saveBaseline(targets[targets.length - 1]);
      }
      if (targets.length === 2) {
        onProgress({ phase: 'sync', done: 0, total: 0 });
        await replicate({ from: targets[0], to: targets[1], onProgress });
        await replicate({ from: targets[1], to: targets[0], onProgress });
      }
      this.lastSyncError = '';
    } catch (e) {
      this.lastSyncError = e && e.message || String(e);
      this.onState && this.onState({ syncError: this.lastSyncError });
    }
    await this.countPending();
  }

  /**
   * La clé a peut-être reçu une autre lettre de lecteur : on la retrouve par le numéro de série
   * du volume mémorisé à la configuration, puis on met la configuration à jour.
   */
  async relocate() {
    const c = this.config.get();
    if (process.platform !== 'win32' || !(c.destDev || c.destId)) return false;
    const sys = (process.env.SystemDrive || 'C:').toUpperCase();
    for (const L of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
      const root = L + ':\\';
      if (root === c.destPath || L + ':' === sys) continue;
      try {
        const st = await fsp.stat(root, { bigint: true });
        const id = c.destId ? await Store.readId(root) : '';
        // Le bon disque : même empreinte de dossier ; sinon même numéro de série de volume (si le dossier n'a pas d'empreinte lisible).
        const same = c.destId ? id === c.destId : String(st.dev) === String(c.destDev);
        if (same) {
          this.config.set({ destPath: root, destDev: String(st.dev) });
          this.onState && this.onState({ relocated: root });
          return true;
        }
      } catch {
        /* lecteur absent */
      }
    }
    return false;
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.tickInner();
    } finally {
      this.ticking = false;
    }
  }

  /** 'ok' | 'absent' | 'locked' | 'other' (voir Store.probe) */
  async status() {
    const c = this.config.get();
    if (!c.destPath) return 'absent';
    return new Store(c.destPath).probe(c.destDev, c.destId);
  }

  async tickInner() {
    const c = this.config.get();
    if (!this.config.isConfigured()) return;
    const usbConf = this.usbConfigured();
    let st = usbConf ? await this.status() : 'absent';
    if (usbConf && st !== 'ok' && st !== 'locked' && !this.running && Date.now() - (this.lastRelocate || 0) >= RELOCATE_EVERY_MS) {
      this.lastRelocate = Date.now();
      if (await this.relocate()) st = await this.status();
    }
    if (st === 'ok' && c.destDev) {
      // Reconnu par son empreinte mais avec un autre numéro de série (reformatage, clonage) : on met la mémoire à jour.
      try { const dev = String((await fsp.stat(c.destPath, { bigint: true })).dev); if (dev !== String(c.destDev)) this.config.set({ destDev: dev }); } catch { /* disque parti entre-temps */ }
    }
    if (st === 'ok' && !c.destId) {
      // Mémorise l'empreinte du dossier de sauvegarde dès qu'il existe.
      const id = await Store.ensureId(c.destPath).catch(() => '');
      if (id) this.config.set({ destId: id });
    }
    const usbOk = st === 'ok';
    const netOk = (await this.netStatus()) === 'ok';
    const online = usbOk || netOk;
    const locked = st === 'locked' && !netOk;
    const pending = await this.countPending();
    const justPlugged = (usbOk && this.wasUsb === false) || (netOk && this.wasNet === false);
    if (this.wasOnline !== online || this.wasLocked !== locked || this.wasNet !== netOk || this.wasPending !== pending) {
      this.onState && this.onState({ online, locked, netOnline: netOk, pending });
    }
    this.wasOnline = online;
    this.wasLocked = locked;
    this.wasUsb = usbOk;
    this.wasNet = netOk;
    this.wasPending = pending;
    if (this.running) return;
    // Réseau revenu : on renvoie tout de suite ce qui attendait, sans attendre l'échéance.
    if (netOk && pending) { this.running = true; try { await this.reconcile(usbOk, netOk); } finally { this.running = false; } }
    if (!c.autoBackup) return;
    if (!usbOk && !netOk && !this.netConfigured()) return; // rien où écrire, même en attente
    if (justPlugged) {
      await sleep(SETTLE_AFTER_PLUG_MS);
      if (!(await this.online()) && !this.netConfigured()) return;
    }
    const due = Date.now() - this.lastAttempt >= c.intervalMin * 60_000;
    if (justPlugged || due) await this.backupNow({ background: true }).catch(() => {});
  }

  /** @param {{background?:boolean}} [o] en arrière-plan (automatique) : 2 copies en parallèle au lieu de 4, pour rester discret */
  async backupNow(o = {}) {
    if (this.running) return { busy: true };
    if (!this.config.isConfigured()) throw new Error(mt('Backin-Time n’est pas encore configuré.'));
    const usbOk = await this.usbOk();
    const netOk = (await this.netStatus()) === 'ok';
    if (!usbOk && !netOk && !this.netConfigured()) throw new Error(mt('Le support de sauvegarde est introuvable. Branchez la clé USB.'));
    this.running = true;
    this.lastAttempt = Date.now();
    this.onState && this.onState({ running: true });
    try {
      if (this.prepare) { try { await this.prepare(); } catch { /* copie annexe facultative */ } }
      await this.reconcile(usbOk, netOk);
      const c = this.config.get();
      const common = { sources: this.config.enabledSources(), onProgress: (p) => this.onProgress && this.onProgress(p), concurrency: o.background ? 2 : 4 };
      let res;
      let into = null; // dépôt réel qui a reçu la sauvegarde
      if (usbOk) { res = await runBackup({ dest: c.destPath, ...common }); into = new Store(c.destPath); }
      else if (netOk) { this.netStore(); res = await runBackup({ dest: c.netPath, ...common }); into = this.netStore(); }
      else {
        // Réseau perdu : la sauvegarde continue dans un dépôt d'attente, renvoyé dès le retour du réseau.
        const sp = await this.chooseSpool();
        res = await runBackup({ dest: sp.dest, baseline: await this.loadBaseline(), ...common });
        res.queued = true;
      }
      if (into) { await this.saveBaseline(into); await this.reconcile(usbOk, netOk); }
      await this.countPending();
      this.onDone && this.onDone(res);
      if (into) await this.autoPurge(usbOk, netOk);
      return res;
    } catch (e) {
      if (e && e.code === 'SUPPORT_RETIRE') {
        // Clé arrachée ou réseau perdu : l'état est revu au prochain passage ; la sauvegarde reprendra toute seule.
        this.wasOnline = false;
        this.wasUsb = false;
        this.wasNet = false;
        this.onState && this.onState({ online: false });
      }
      throw e;
    } finally {
      this.running = false;
      this.onState && this.onState({ running: false });
    }
  }
}

/**
 * Purge automatique après une sauvegarde : applique la politique de
 * conservation (au plus toutes les 6 h) et libère de la place si la clé
 * est presque pleine. Une erreur de purge ne fait jamais échouer la sauvegarde.
 */
Scheduler.prototype.autoPurge = async function autoPurge(usbOk = true, netOk = false) {
  try {
    const c = this.config.get();
    const dests = [...(usbOk && c.destPath ? [c.destPath] : []), ...(netOk && c.netPath ? [c.netPath] : [])];
    const due = Date.now() - this.lastPurge >= PURGE_EVERY_MS;
    let last = null;
    for (const dest of dests) {
      const space = await defaultFree(dest).catch(() => null);
      let target = 0;
      if (c.autoReclaim && space && space.total) {
        const low = Math.max(1 * GIB, 0.05 * space.total);
        if (space.free < low) target = Math.max(2 * GIB, 0.1 * space.total);
      }
      if (!due && !target) continue;
      this.lastPurge = Date.now();
      if (dest === c.netPath) this.netStore();
      const r = await purge({ dest, policy: c.retention, targetFreeBytes: target });
      if (r.deleted.length && this.onPurged) this.onPurged({ ...r, auto: true });
      last = r;
    }
    return last;
  } catch (e) {
    this.onPurged && this.onPurged({ error: e.message, auto: true });
    return null;
  }
};

/** Purge demandée par l'utilisateur (après aperçu et confirmation). */
Scheduler.prototype.purgeNow = async function purgeNow(policy) {
  if (this.running) throw new Error(mt('Une opération est déjà en cours. Réessayez dans un instant.'));
  const dest = await this.activeDest();
  if (!dest) throw new Error(mt('Le support de sauvegarde est introuvable. Branchez la clé USB.'));
  this.running = true;
  this.onState && this.onState({ running: true });
  try {
    const c = this.config.get();
    if (dest === c.netPath) this.netStore();
    const r = await purge({ dest, policy: policy || c.retention });
    this.lastPurge = Date.now();
    this.onPurged && this.onPurged({ ...r, auto: false });
    return r;
  } finally {
    this.running = false;
    this.onState && this.onState({ running: false });
  }
};

module.exports = { Scheduler };
