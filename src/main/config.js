'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  destPath: '',
  sources: [],
  skin: 'aurore',
  intervalMin: 60,
  autoBackup: true,
  launchAtLogin: true,
  retention: { mode: 'smart', maxAgeDays: 0 },
  autoReclaim: true,
  destDev: '',
  wheelSens: 7,
};

class Config {
  constructor(dir) {
    this.file = path.join(dir, 'config.json');
    this.data = { ...DEFAULTS };
    try {
      this.data = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch {
      /* première exécution */
    }
  }
  get() {
    return JSON.parse(JSON.stringify(this.data));
  }
  isConfigured() {
    return !!this.data.destPath && this.data.sources.some((s) => s.enabled !== false);
  }
  set(patch) {
    const next = { ...this.data, ...patch };
    // Le support est désigné par sa lettre de lecteur (ex. « E:\\ »).
    const m = /^([a-zA-Z]):/.exec(String(next.destPath || ''));
    if (m) next.destPath = m[1].toUpperCase() + ':\\';
    next.wheelSens = Math.max(1, Math.min(10, Math.round(Number(next.wheelSens) || 7)));
    next.destDev = String(next.destDev || '');
    next.intervalMin = Math.max(5, Math.min(1440, Number(next.intervalMin) || 60));
    next.sources = (next.sources || []).map((s) => ({
      id: String(s.id).replace(/[^\w-]/g, ''),
      label: String(s.label),
      path: String(s.path),
      enabled: s.enabled !== false,
    }));
    const r = next.retention || {};
    next.retention = {
      mode: r.mode === 'keep-all' ? 'keep-all' : 'smart',
      maxAgeDays: Math.max(0, Math.min(36500, Math.round(Number(r.maxAgeDays) || 0))),
    };
    next.autoReclaim = next.autoReclaim !== false;
    this.data = next;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
    return this.get();
  }
  enabledSources() {
    return this.data.sources.filter((s) => s.enabled !== false);
  }
}

module.exports = { Config, DEFAULTS };
