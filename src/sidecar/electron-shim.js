'use strict';
/**
 * Remplace le module « electron » dans le service de fond lancé par la coque Tauri : main.js tourne tel quel.
 * Tout ce qui touche à l'écran (fenêtre, icône de notification, notifications, boîtes de dialogue) est
 * transmis à la coque Rust par `global.__btHost.call(méthode, arguments)`.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');

const host = () => global.__btHost;
const noop = () => {};
const hostCall = (m, a) => host().call(m, a);

// ---- app ----------------------------------------------------------------------------------------
let paths = {};
try {
  paths = JSON.parse(process.env.BT_PATHS || '{}');
} catch {
  /* chemins par défaut ci-dessous */
}
const home = paths.home || os.homedir();
const defaults = {
  home,
  appData: paths.appData || process.env.APPDATA || path.join(home, 'AppData', 'Roaming'),
  documents: paths.documents || path.join(home, 'Documents'),
  desktop: paths.desktop || path.join(home, 'Desktop'),
  pictures: paths.pictures || path.join(home, 'Pictures'),
  videos: paths.videos || path.join(home, 'Videos'),
  music: paths.music || path.join(home, 'Music'),
  downloads: paths.downloads || path.join(home, 'Downloads'),
  temp: os.tmpdir(),
};
const overrides = {};
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

class App extends EventEmitter {
  constructor() {
    super();
    this.isPackaged = true;
    this.name = 'Backin-Time';
  }
  getPath(n) {
    return overrides[n] || defaults[n] || defaults.appData;
  }
  setPath(n, p) {
    overrides[n] = p;
  }
  getVersion() {
    try {
      return require('../../package.json').version;
    } catch {
      return '0.0.0';
    }
  }
  getLocale() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().locale || 'fr';
    } catch {
      return 'fr';
    }
  }
  whenReady() {
    return Promise.resolve();
  }
  requestSingleInstanceLock() {
    return true; // géré par la coque (une seconde instance se contente de réveiller la première)
  }
  setAppUserModelId() {}
  /** Démarrage avec Windows : clé « Run » de l'utilisateur (aucun droit particulier). */
  setLoginItemSettings({ openAtLogin, args = [] } = {}) {
    if (process.platform !== 'win32') return;
    const exe = process.env.BT_EXE;
    if (!exe) return;
    const cmd = openAtLogin
      ? ['add', RUN_KEY, '/v', 'Backin-Time', '/t', 'REG_SZ', '/d', `"${exe}" ${args.join(' ')}`.trim(), '/f']
      : ['delete', RUN_KEY, '/v', 'Backin-Time', '/f'];
    execFile('reg.exe', cmd, { windowsHide: true }, noop);
  }
  quit() {
    this.emit('before-quit');
    hostCall('app.quit').catch(noop);
    setTimeout(() => process.exit(0), 1500).unref();
  }
}
const app = new App();

// ---- ipcMain -------------------------------------------------------------------------------------
const ipcHandlers = new Map();
const ipcMain = {
  handle: (ch, fn) => ipcHandlers.set(ch, fn),
  on: noop,
};

// ---- fenêtre -------------------------------------------------------------------------------------
class BrowserWindow extends EventEmitter {
  constructor(opts = {}) {
    super();
    this._destroyed = false;
    this.webContents = { send: (_ch, msg) => host().send(msg), setWindowOpenHandler: noop, on: noop };
    BrowserWindow._current = this;
    hostCall('window.create', { fullscreen: !!opts.fullscreen, width: opts.width, height: opts.height, minWidth: opts.minWidth, minHeight: opts.minHeight })
      .then(() => this.emit('ready-to-show'))
      .catch((e) => console.error('Fenêtre', e.message));
  }
  _closed() {
    if (this._destroyed) return;
    this._destroyed = true;
    if (BrowserWindow._current === this) BrowserWindow._current = null;
    this.emit('closed');
    app.emit('window-all-closed');
  }
  loadFile() {}
  setMenuBarVisibility() {}
  isDestroyed() {
    return this._destroyed;
  }
  isMinimized() {
    return false;
  }
  show() {
    hostCall('window.show').catch(noop);
  }
  restore() {
    this.show();
  }
  focus() {
    this.show();
  }
  minimize() {
    hostCall('window.minimize').catch(noop);
  }
  close() {
    hostCall('window.close').catch(noop);
  }
}

// ---- images de l'icône de notification --------------------------------------------------------------
const nativeImage = {
  createFromPath: (p) => ({ path: p, isEmpty: () => !fs.existsSync(p) }),
};

// ---- menu + icône de notification -------------------------------------------------------------------
const Menu = {
  buildFromTemplate: (template) => ({ template }),
};

class Tray extends EventEmitter {
  constructor(img) {
    super();
    this._clicks = new Map();
    hostCall('tray.create', { icon: img.path }).catch((e) => console.error('Tray', e.message));
  }
  setImage(img) {
    hostCall('tray.setImage', { icon: img.path }).catch(noop);
  }
  setToolTip(t) {
    hostCall('tray.setToolTip', { text: String(t) }).catch(noop);
  }
  setContextMenu(menu) {
    this._clicks.clear();
    const items = (menu.template || []).map((it, i) => {
      if (it.type === 'separator') return { separator: true };
      this._clicks.set(String(i), it.click);
      return { id: String(i), label: it.label };
    });
    hostCall('tray.setMenu', { items }).catch(noop);
  }
  displayBalloon({ title, content } = {}) {
    notify(title, content);
  }
  _menu(id) {
    const f = this._clicks.get(String(id));
    if (f) f();
  }
}
let trayInstance = null;
const TrayWrapper = class extends Tray {
  constructor(img) {
    super(img);
    trayInstance = this;
  }
};

// ---- notifications / dialogues / shell ---------------------------------------------------------------
function notify(title, body) {
  hostCall('notify', { title: String(title || ''), body: String(body || '') }).catch(noop);
}

class Notification {
  static isSupported() {
    return true;
  }
  constructor(o = {}) {
    this.o = o;
  }
  on() {} // Windows ne rappelle pas l'application au clic sur une notification de bureau
  show() {
    notify(this.o.title, this.o.body);
  }
}

const dialog = {
  async showOpenDialog(a, b) {
    const o = b || a || {};
    const props = o.properties || [];
    return hostCall('dialog.open', { title: o.title, directory: props.includes('openDirectory'), filters: o.filters || [] });
  },
};

const shell = {
  async openPath(p) {
    if (process.platform !== 'win32') return '';
    spawn('explorer.exe', [p], { detached: true, stdio: 'ignore', windowsHide: false }).on('error', noop).unref();
    return '';
  },
  showItemInFolder(p) {
    if (process.platform !== 'win32') return;
    spawn('explorer.exe', [`/select,${p}`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).on('error', noop).unref();
  },
};

// ---- événements venant de la coque -----------------------------------------------------------------
function wire(events) {
  events.on('second-instance', () => app.emit('second-instance'));
  events.on('window-closed', () => BrowserWindow._current && BrowserWindow._current._closed());
  events.on('tray-click', () => trayInstance && trayInstance.emit('click'));
  events.on('tray-dblclick', () => trayInstance && trayInstance.emit('double-click'));
  events.on('tray-menu', (id) => trayInstance && trayInstance._menu(id));
}

module.exports = {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  Tray: TrayWrapper,
  Menu,
  nativeImage,
  Notification,
  ipcHandlers,
  wire,
};
