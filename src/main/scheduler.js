'use strict';
const { runBackup, Store } = require('../engine');

/**
 * Lance les sauvegardes automatiques : à intervalle régulier, et dès que
 * le support (clé USB) redevient disponible.
 */
class Scheduler {
  constructor({ config, onProgress, onDone, onState }) {
    this.config = config;
    this.onProgress = onProgress;
    this.onDone = onDone;
    this.onState = onState;
    this.running = false;
    this.lastAttempt = 0;
    this.wasOnline = null;
    this.timer = null;
  }

  start() {
    this.stop();
    this.timer = setInterval(() => this.tick().catch(() => {}), 30_000);
    setTimeout(() => this.tick().catch(() => {}), 3_000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async online() {
    const c = this.config.get();
    if (!c.destPath) return false;
    return new Store(c.destPath).isOnline();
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
      return res;
    } finally {
      this.running = false;
      this.onState && this.onState({ running: false });
    }
  }
}

module.exports = { Scheduler };
