'use strict';
const fsp = require('fs').promises;
const { mt } = require('./strings');
const { runBackup, purge, defaultFree, Store } = require('../engine');

const GIB = 1024 ** 3;
const PURGE_EVERY_MS = 6 * 3600e3;
const PROBE_MS = 5000; // détection du branchement / débranchement de la clé (un simple stat)
const SETTLE_AFTER_PLUG_MS = 3000; // laisse Windows finir de monter le volume
const RELOCATE_EVERY_MS = 5000; // balayage des lettres par numéro de série : quelques stat, sans PowerShell
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Lance les sauvegardes automatiques : à intervalle régulier, et dès que
 * le support (clé USB) redevient disponible.
 */
class Scheduler {
  constructor({ config, onProgress, onDone, onState, onPurged, prepare }) {
    this.prepare = prepare;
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

  async online() {
    const c = this.config.get();
    if (!c.destPath) return false;
    return new Store(c.destPath).isOnline(c.destDev, c.destId);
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
    let st = await this.status();
    if (st !== 'ok' && st !== 'locked' && !this.running && Date.now() - (this.lastRelocate || 0) >= RELOCATE_EVERY_MS) {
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
    const online = st === 'ok';
    const locked = st === 'locked';
    const justPlugged = online && this.wasOnline === false;
    if (this.wasOnline !== online || this.wasLocked !== locked) this.onState && this.onState({ online, locked });
    this.wasOnline = online;
    this.wasLocked = locked;
    if (!online || !c.autoBackup || this.running) return;
    if (justPlugged) {
      await sleep(SETTLE_AFTER_PLUG_MS);
      if (!(await this.online())) return;
    }
    const due = Date.now() - this.lastAttempt >= c.intervalMin * 60_000;
    if (justPlugged || due) await this.backupNow({ background: true }).catch(() => {});
  }

  /** @param {{background?:boolean}} [o] en arrière-plan (automatique) : 2 copies en parallèle au lieu de 4, pour rester discret */
  async backupNow(o = {}) {
    if (this.running) return { busy: true };
    if (!this.config.isConfigured()) throw new Error(mt('Backin-Time n’est pas encore configuré.'));
    if (!(await this.online())) throw new Error(mt('Le support de sauvegarde est introuvable. Branchez la clé USB.'));
    this.running = true;
    this.lastAttempt = Date.now();
    this.onState && this.onState({ running: true });
    try {
      if (this.prepare) { try { await this.prepare(); } catch { /* copie annexe facultative */ } }
      const c = this.config.get();
      const res = await runBackup({
        dest: c.destPath,
        sources: this.config.enabledSources(),
        onProgress: (p) => this.onProgress && this.onProgress(p),
        concurrency: o.background ? 2 : 4,
      });
      this.onDone && this.onDone(res);
      await this.autoPurge();
      return res;
    } catch (e) {
      if (e && e.code === 'SUPPORT_RETIRE') {
        // Clé arrachée : l'état passe tout de suite à « absent » ; la sauvegarde reprendra au rebranchement.
        this.wasOnline = false;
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
Scheduler.prototype.autoPurge = async function autoPurge() {
  try {
    const c = this.config.get();
    const space = await defaultFree(c.destPath).catch(() => null);
    let target = 0;
    if (c.autoReclaim && space && space.total) {
      const low = Math.max(1 * GIB, 0.05 * space.total);
      if (space.free < low) target = Math.max(2 * GIB, 0.1 * space.total);
    }
    const due = Date.now() - this.lastPurge >= PURGE_EVERY_MS;
    if (!due && !target) return null;
    this.lastPurge = Date.now();
    const r = await purge({ dest: c.destPath, policy: c.retention, targetFreeBytes: target });
    if (r.deleted.length && this.onPurged) this.onPurged({ ...r, auto: true });
    return r;
  } catch (e) {
    this.onPurged && this.onPurged({ error: e.message, auto: true });
    return null;
  }
};

/** Purge demandée par l'utilisateur (après aperçu et confirmation). */
Scheduler.prototype.purgeNow = async function purgeNow(policy) {
  if (this.running) throw new Error(mt('Une opération est déjà en cours. Réessayez dans un instant.'));
  if (!(await this.online())) throw new Error(mt('Le support de sauvegarde est introuvable. Branchez la clé USB.'));
  this.running = true;
  this.onState && this.onState({ running: true });
  try {
    const c = this.config.get();
    const r = await purge({ dest: c.destPath, policy: policy || c.retention });
    this.lastPurge = Date.now();
    this.onPurged && this.onPurged({ ...r, auto: false });
    return r;
  } finally {
    this.running = false;
    this.onState && this.onState({ running: false });
  }
};

module.exports = { Scheduler };
