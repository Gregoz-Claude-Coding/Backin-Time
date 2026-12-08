'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  destPath: '',
  sources: [],
  skin: 'aurore',
  skinDim: 0,
  customSkins: [],
  intervalMin: 60,
  autoBackup: true,
  launchAtLogin: true,
  retention: { mode: 'smart', maxAgeDays: 0 },
  autoReclaim: true,
  destDev: '',
  destLabel: '',
  lang: '',
  destId: '',
  storeUser: '',
  netEnabled: false,
  netPath: '',
  spoolPath: '',
  wheelSens: 7,
  sounds: true,
};

/**
 * Chemin de destination réseau : lettre de lecteur (« Z: » ou « Z:\\Sauvegardes »), chemin UNC (« \\\\serveur\\partage\\dossier »)
 * ou tout autre chemin absolu. '' si le chemin n'est pas absolu.
 */
function normalizeNetPath(p) {
  let v = String(p || '').trim().replace(/^"(.*)"$/, '$1');
  if (!v) return '';
  if (/^[a-zA-Z]:$/.test(v)) v += '\\';
  const unc = /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(v);
  const drive = /^[a-zA-Z]:[\\/]/.test(v);
  const posix = v.startsWith('/') && !v.startsWith('//');
  if (!unc && !drive && !posix) return '';
  if (drive) v = v[0].toUpperCase() + v.slice(1);
  while (v.length > 3 && /[\\/]$/.test(v)) v = v.slice(0, -1);
  return v;
}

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
    return (!!this.data.destPath || (!!this.data.netEnabled && !!this.data.netPath)) && this.data.sources.some((s) => s.enabled !== false);
  }
  set(patch) {
    const next = { ...this.data, ...patch };
    // Le support est désigné par sa lettre de lecteur (ex. « E:\\ »).
    const m = /^([a-zA-Z]):/.exec(String(next.destPath || ''));
    if (m) next.destPath = m[1].toUpperCase() + ':\\';
    next.customSkins = (Array.isArray(next.customSkins) ? next.customSkins : [])
      .filter((x) => x && /^custom-[a-z0-9]{6,20}$/.test(String(x.id)))
      .map((x) => ({ id: String(x.id), label: String(x.label || 'Mon image').slice(0, 24) }));
    next.skinDim = Math.max(0, Math.min(70, Math.round(Number(next.skinDim) || 0)));
    // Le décor choisi doit exister : sinon retour à Aurore.
    if (!(String(next.skin) === 'aurore' || /^[\w-]+$/.test(String(next.skin)) && !String(next.skin).startsWith('custom-') || next.customSkins.some((x) => x.id === next.skin))) next.skin = 'aurore';
    next.storeUser = /^[^\\/:*?"<>|]{1,64}$/.test(String(next.storeUser || '')) ? String(next.storeUser) : '';
    next.netPath = normalizeNetPath(next.netPath);
    next.netEnabled = !!next.netEnabled && !!next.netPath;
    next.spoolPath = normalizeNetPath(next.spoolPath);
    next.sounds = next.sounds !== false;
    next.extrasAsked = !!next.extrasAsked;
    next.binAsked = !!next.binAsked;
    next.wheelSens = Math.max(1, Math.min(10, Math.round(Number(next.wheelSens) || 7)));
    next.destDev = String(next.destDev || '');
    next.lang = /^(fr|en|de|es|it|pt|nl|pl|ro|hu)$/.test(String(next.lang)) ? String(next.lang) : '';
    next.destId = String(next.destId || '').slice(0, 64);
    next.destLabel = String(next.destLabel || '').slice(0, 64);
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

module.exports = { Config, DEFAULTS, normalizeNetPath };
