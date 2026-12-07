'use strict';
const { runBackup, purge, defaultFree, Store } = require('../engine');

const GIB = 1024 ** 3;
const PURGE_EVERY_MS = 6 * 3600e3;

/**
 * Lance les sauvegardes automatiques : à intervalle régulier, et dès que
 * le support (clé USB) redevient disponible.
 */
class Scheduler {
  constructor({ config, onProgress, onDone, onState, onPurged }) {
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
    this.timer = setInterval(() => this.tick().catch(() => {}), 60_000);
    setTimeout(() => this.tick().catch(() => {}), 3_000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async online() {
    const c = this.config.get();
    if (!c.destPath) return false;
    return new Store(c.destPath).isOnline(c.destDev);
  }

  async tick() {
    const c = this.config.get();
    if (!this.config.isConfigured()) return;
    const online = await this.online();
    const justPlugged = online && this.wasOnline === false;
    if (this.wasOnline !== online) this.onState && this.onState({ online });
    this.wasOnline = online;
    if (!online || !c.autoBackup || this.running) return;
    const due = Date.now() - this.lastAttempt >= c.intervalMin * 60_000;
    if (justPlugged || due) await this.backupNow();
  }

  async backupNow() {
    if (this.running) return { busy: true };
    if (!this.config.isConfigured()) throw new Error('FilesTimer n\'est pas encore configuré.');
    if (!(await this.online())) throw new Error('Le support de sauvegarde est introuvable. Branchez la clé USB.');
    this.running = true;
    this.lastAttempt = Date.now();
    this.onState && this.onState({ running: true });
    try {
      const c = this.config.get();
      const res = await runBackup({
        dest: c.destPath,
        sources: this.config.enabledSources(),
        onProgress: (p) => this.onProgress && this.onProgress(p),
      });
      this.onDone && this.onDone(res);
      await this.autoPurge();
      return res;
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
  if (this.running) throw new Error('Une opération est déjà en cours. Réessayez dans un instant.');
  if (!(await this.online())) throw new Error('Le support de sauvegarde est introuvable. Branchez la clé USB.');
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
