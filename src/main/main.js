'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, Notification } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Config } = require('./config');
const { Scheduler } = require('./scheduler');
const strings = require('./strings');
const { mt } = strings;
const { listRemovableDrives, quickDrives, driveDiag } = require('./drives');
const engine = require('../engine');
const { Skins } = require('./skins');
const { EXTRAS_ID, EXTRAS_LABEL, stageExtras } = require('./extras');
const { applyExtras, summary: extrasSummary } = require('./extras-restore');
const { BIN_ID, BIN_LABEL, stageRecycleBin } = require('./recyclebin');

const ICONS = path.join(__dirname, '..', '..', 'assets', 'icons');
const ICON = path.join(ICONS, 'app.png');
const trayImg = (n) => nativeImage.createFromPath(path.join(ICONS, n + '.png'));
let trayIcons = null;
const trayState = { online: false, running: false };
let spinTimer = null;
let spinFrame = 0;
let spinSince = 0;
let spinStopTimer = null;
const MIN_SPIN_MS = 3000; // l'animation reste visible même si la sauvegarde est instantanée
let win = null;
let tray = null;
let skins = null;
let notifiedTray = false;
let quitting = false;
let config;
let scheduler;
let store = null;
let storeDest = '';

function getStore() {
  const c = config.get();
  if (!store || storeDest !== c.destPath) {
    storeDest = c.destPath;
    store = new engine.Store(c.destPath);
  }
  return store;
}

function send(msg) {
  if (win && !win.isDestroyed()) win.webContents.send('app:event', msg);
}

const extrasDir = () => path.join(app.getPath('userData'), 'staging');
const binDir = () => path.join(app.getPath('userData'), 'staging-corbeille');
/** Ajoute (une fois) la source « Favoris et accès rapide » aux configurations existantes. */
function ensureExtras(c) {
  if (!c.sources.some((s) => s.id === EXTRAS_ID)) c.sources.push({ id: EXTRAS_ID, label: EXTRAS_LABEL, path: extrasDir(), enabled: true });
  return c;
}

/** Ajoute (une fois) la source « Corbeille » aux configurations existantes. */
function ensureBin(c) {
  if (!c.sources.some((s) => s.id === BIN_ID)) c.sources.push({ id: BIN_ID, label: BIN_LABEL, path: binDir(), enabled: true });
  return c;
}

function defaultSources() {
  const mk = (id, label, name) => {
    try {
      return { id, label, path: app.getPath(name), enabled: id !== 'videos' && id !== 'music' };
    } catch {
      return null;
    }
  };
  return [
    mk('desktop', 'Bureau', 'desktop'),
    mk('documents', 'Documents', 'documents'),
    mk('downloads', 'Téléchargements', 'downloads'),
    mk('pictures', 'Images', 'pictures'),
    mk('videos', 'Vidéos', 'videos'),
    mk('music', 'Musique', 'music'),
    { id: BIN_ID, label: BIN_LABEL, path: binDir(), enabled: true },
    { id: EXTRAS_ID, label: EXTRAS_LABEL, path: extrasDir(), enabled: true },
  ].filter(Boolean);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    frame: false,
    fullscreen: true, // application immersive : plein écran
    backgroundColor: '#000000',
    title: 'Backin-Time',
    icon: fs.existsSync(ICON) ? ICON : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  // Aucune navigation externe depuis l'interface.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // La croix ferme réellement la fenêtre (le moteur de rendu est détruit : ~0 Mo et 0 % CPU),
  // mais l'application reste en tâche de fond avec son icône dans la zone de notification.
  // Sans icône de notification, on ne détruit pas la fenêtre : on la réduit (sinon plus aucun moyen de la rouvrir).
  win.on('close', (e) => {
    if (!quitting && !tray && config.isConfigured()) {
      e.preventDefault();
      win.minimize();
    }
  });
  win.on('closed', () => {
    win = null;
    if (!quitting && tray && config.isConfigured() && !notifiedTray) {
      notifiedTray = true;
      tray.displayBalloon && tray.displayBalloon({ title: 'Backin-Time', content: mt('Backin-Time continue à sauvegarder en arrière-plan. Clic droit sur l’icône pour quitter.'), iconType: 'info' });
    }
  });
}

function showWindow() {
  if (!win) createWindow();
  else {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}

function createTray() {
  trayIcons = { idle: trayImg('tray-idle'), off: trayImg('tray-off'), sync: Array.from({ length: 12 }, (_, i) => trayImg('tray-sync-' + String(i).padStart(2, '0'))) };
  if (trayIcons.off.isEmpty()) return console.error('Icônes de la zone de notification introuvables');
  try {
    tray = new Tray(trayIcons.off);
  } catch (e) {
    console.error('Tray', e);
    return;
  }
  updateTray();
  buildTrayMenu();
  // Un clic ouvre la fenêtre ; un double-clic lance une sauvegarde (avec notification de confirmation).
  bindTrayEvents();
}

function buildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: mt('Ouvrir Backin-Time'), click: showWindow },
      {
        label: mt('Sauvegarder maintenant'),
        click: () => manualBackup().catch((e) => send({ type: 'error', message: e.message })),
      },
      { type: 'separator' },
      {
        label: mt('Quitter Backin-Time (arrête les sauvegardes)'),
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ])
  );
}

function bindTrayEvents() {
  let clickTimer = null;
  tray.on('click', () => {
    clearTimeout(clickTimer);
    clickTimer = setTimeout(showWindow, 350);
  });
  tray.on('double-click', () => {
    clearTimeout(clickTimer);
    manualBackup().catch((e) => send({ type: 'error', message: e.message }));
  });
}

function setRunning(on) {
  if (on) {
    clearTimeout(spinStopTimer);
    spinStopTimer = null;
    if (!trayState.running) spinSince = Date.now();
    trayState.running = true;
  } else if (trayState.running && !spinStopTimer) {
    const left = MIN_SPIN_MS - (Date.now() - spinSince);
    if (left <= 0) trayState.running = false;
    else
      spinStopTimer = setTimeout(() => {
        spinStopTimer = null;
        trayState.running = false;
        updateTray();
      }, left);
  }
}

function toast(title, body, onClick) {
  try {
    if (Notification.isSupported()) {
      const n = new Notification({ title, body, icon: ICON, silent: true });
      if (onClick) n.on('click', onClick);
      n.show();
    }
  } catch {
    /* notifications indisponibles : sans importance */
  }
}

/** Sauvegarde demandée par l'utilisateur : notification de début et de fin, même s'il n'y a rien de neuf. */
async function manualBackup() {
  toast('Backin-Time', mt('Sauvegarde en cours…'));
  try {
    const r = await scheduler.backupNow();
    if (r && r.busy) return r;
    const n = r.skipped ? ' ' + mt('{n} fichier(s) ouvert(s) seront repris au prochain passage.', { n: r.skipped }) : '';
    if (r.changed) toast(mt('Sauvegarde terminée'), mt('{a} nouveau(x), {m} modifié(s), {d} supprimé(s).', { a: r.added, m: r.modified, d: r.deleted }) + n);
    else toast(mt('Tout est à jour'), mt('Aucun changement depuis la dernière sauvegarde.') + n);
    return r;
  } catch (e) {
    toast(mt('Sauvegarde impossible'), e.message);
    throw e;
  }
}

/** Icône de zone de notification : grise sans support, en couleur au repos, flèche tournante pendant la sauvegarde. */
function updateTray() {
  if (!tray || !trayIcons) return;
  if (trayState.running) {
    tray.setToolTip(mt('Backin-Time — sauvegarde en cours…'));
    if (!spinTimer) {
      spinTimer = setInterval(() => {
        spinFrame = (spinFrame + 1) % trayIcons.sync.length;
        tray.setImage(trayIcons.sync[spinFrame]);
      }, 110);
      tray.setImage(trayIcons.sync[0]);
    }
    return;
  }
  if (spinTimer) {
    clearInterval(spinTimer);
    spinTimer = null;
  }
  if (trayState.online) {
    tray.setImage(trayIcons.idle);
    tray.setToolTip(mt('Backin-Time — protégé · double-clic : sauvegarder maintenant'));
  } else {
    tray.setImage(trayIcons.off);
    tray.setToolTip(mt('Backin-Time — aucun support externe : sauvegarde impossible'));
  }
}

function guardRoot(root) {
  const src = config.get().sources.find((s) => s.id === root);
  if (!src) throw new Error('Dossier inconnu');
  return src;
}

function registerIpc() {
  ipcMain.handle('state:get', async () => {
    const c = config.get();
    if (!c.sources.length) c.sources = defaultSources();
    else if (!c.extrasAsked || !c.binAsked) Object.assign(c, config.set({ sources: ensureBin(c.extrasAsked ? c : ensureExtras(c)).sources, extrasAsked: true, binAsked: true }));
    const status = c.destPath ? await getStore().probe(c.destDev, c.destId) : 'absent';
    const online = status === 'ok';
    return {
      config: c,
      locked: status === 'locked',
      configured: config.isConfigured(),
      online,
      foreign: status === 'other',
      running: scheduler.running,
      version: app.getVersion(),
      user: engine.Store.user,
      platform: process.platform,
    };
  });

  ipcMain.handle('drives:quick', () => quickDrives());
  ipcMain.handle('drives:list', () => listRemovableDrives());
  ipcMain.handle('drives:diag', () => driveDiag());

  // Déverrouillage BitLocker : on ouvre l'invite de Windows. Le code PIN, le mot de passe ou la clé de
  // récupération sont saisis dans Windows uniquement : Backin-Time ne les voit ni ne les enregistre.
  ipcMain.handle('drive:unlock', (_e, letter) => {
    const m = /^([a-zA-Z]):?\\?$/.exec(String(letter || ''));
    if (!m || process.platform !== 'win32') return { error: 'Lecteur invalide' };
    const L = m[1].toUpperCase() + ':';
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'bdeunlock.exe');
    return new Promise((resolve) => {
      let done = false;
      const fallback = () => {
        if (done) return;
        done = true;
        // Ouvrir le lecteur dans l'Explorateur déclenche aussi l'invite de déverrouillage.
        shell.openPath(L + '\\').then(() => resolve({ ok: true }));
      };
      try {
        const cp = require('child_process').spawn(exe, [L], { detached: true, stdio: 'ignore' });
        cp.on('error', fallback);
        cp.on('spawn', () => {
          if (done) return;
          done = true;
          cp.unref();
          resolve({ ok: true });
        });
      } catch {
        fallback();
      }
    });
  });

  ipcMain.handle('dialog:pickFolder', async (_e, opts = {}) => {
    const r = await dialog.showOpenDialog(win, {
      title: opts.title || 'Choisir un dossier',
      properties: ['openDirectory', 'createDirectory'],
    });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('config:save', async (_e, patch) => {
    const allowed = {};
    for (const k of ['destPath', 'destLabel', 'lang', 'sources', 'skin', 'intervalMin', 'autoBackup', 'launchAtLogin', 'retention', 'autoReclaim', 'wheelSens', 'skinDim', 'sounds']) if (k in patch) allowed[k] = patch[k];
    if (Array.isArray(allowed.sources)) allowed.sources = allowed.sources.map((x) => (x && x.id === EXTRAS_ID ? { ...x, path: extrasDir() } : x && x.id === BIN_ID ? { ...x, path: binDir() } : x));
    if ('destPath' in allowed) {
      const m = /^([a-zA-Z]):/.exec(String(allowed.destPath || ''));
      if (process.platform === 'win32') {
        if (!m) return { error: mt('Choisissez la lettre d’un lecteur externe (clé USB ou disque externe).') };
        if ((process.env.SystemDrive || 'C:').toUpperCase() === m[1].toUpperCase() + ':') return { error: mt('Le disque système ne peut pas servir de support de sauvegarde : branchez une clé USB ou un disque externe.') };
      }
      allowed.destPath = m ? m[1].toUpperCase() + ':\\' : String(allowed.destPath || '');
      try { allowed.destDev = String(fs.statSync(allowed.destPath, { bigint: true }).dev); } catch (e) { return { error: e && e.code === 'ENOENT' ? mt('Ce lecteur est introuvable. Branchez la clé USB puis réessayez.') : mt('Ce lecteur est verrouillé ou illisible (BitLocker ?). Déverrouillez-le dans Windows puis réessayez.') }; }
    }
    // Nouveau disque choisi : on adopte l'empreinte de son dossier de sauvegarde s'il en a un (sinon elle sera apprise à la première sauvegarde).
    if ('destPath' in allowed) allowed.destId = await engine.Store.ensureId(allowed.destPath).catch(() => '');
    const c = config.set(allowed);
    store = null;
    if ('lang' in allowed) { buildTrayMenu(); updateTray(); }
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!c.launchAtLogin, args: ['--hidden'] });
    return c;
  });

  ipcMain.handle('backup:now', async () => {
    try {
      return await manualBackup();
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle('snaps:list', async () => {
    if (!config.isConfigured()) return { online: false, snapshots: [] };
    const status = await getStore().probe(config.get().destDev, config.get().destId);
    if (status !== 'ok') return { online: false, locked: status === 'locked', snapshots: [] };
    return { online: true, snapshots: await getStore().listSnapshots() };
  });

  ipcMain.handle('dir:list', async (_e, { snapshotId, root, rel = '' }) => {
    const src = guardRoot(root);
    let entries;
    if (!snapshotId) entries = await engine.listLive(src, rel);
    else {
      const manifest = await getStore().loadManifest(snapshotId);
      const view = new engine.SnapshotView(manifest);
      entries = await engine.annotateMissing(view.listDir(root, rel), src);
    }
    return entries;
  });

  const IMG = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp']);
  ipcMain.handle('thumb:get', async (_e, { snapshotId, root, rel }) => {
    try {
      const ext = path.extname(rel).toLowerCase();
      if (!IMG.has(ext)) return null;
      let file;
      if (!snapshotId) file = engine.safeJoin(guardRoot(root).path, rel);
      else {
        const manifest = await getStore().loadManifest(snapshotId);
        const e = manifest.entries[engine.toKey(root, rel)];
        if (!e || e.t !== 'f' || e.s > 25 * 1024 * 1024) return null;
        file = getStore().objectPath(e.h);
      }
      const img = nativeImage.createFromBuffer(await fs.promises.readFile(file));
      if (img.isEmpty()) return null;
      return img.resize({ width: 96, quality: 'good' }).toDataURL();
    } catch {
      return null;
    }
  });

  const targetOf = (t) => {
    if (t && t.mode === 'dir' && t.targetDir) return { mode: 'dir', targetDir: String(t.targetDir) };
    return { mode: 'original' };
  };
  ipcMain.handle('restore:preflight', (_e, { snapshotId, items, target }) =>
    engine.preflight({ dest: config.get().destPath, snapshotId, items, target: targetOf(target) })
  );
  ipcMain.handle('restore:run', async (_e, { snapshotId, items, target, conflict }) => {
    const res = await engine.restore({
      dest: config.get().destPath,
      snapshotId,
      items,
      target: targetOf(target),
      conflict: ['replace', 'keep-both', 'skip'].includes(conflict) ? conflict : 'keep-both',
    });
    return res;
  });

  // Favoris et accès rapide : remis automatiquement dans le profil de l'utilisateur, sans rien demander.
  ipcMain.handle('extras:restore', async (_e, { snapshotId, items }) => {
    const tmp = path.join(app.getPath('userData'), 'restore-tmp');
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
      // On restaure chaque groupe en entier (Edge, Firefox, Acces-rapide, Liens…) pour conserver l'arborescence.
      const tops = [...new Set((items || []).map((i) => String(i.rel).split('/')[0]).filter(Boolean))];
      const res = await engine.restore({ dest: config.get().destPath, snapshotId, items: tops.map((rel) => ({ root: EXTRAS_ID, rel })), target: { mode: 'dir', targetDir: tmp }, conflict: 'replace' });
      if (res.aborted) return { aborted: res.aborted };
      const r = await applyExtras(tmp);
      return { ...r, message: extrasSummary(r) };
    } catch (e) {
      return { error: e.message || String(e) };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  const policyOf = (p) => ({
    mode: p && p.mode === 'keep-all' ? 'keep-all' : 'smart',
    maxAgeDays: Math.max(0, Math.min(36500, Math.round(Number(p && p.maxAgeDays) || 0))),
  });
  // Aperçu : ne supprime rien, annonce ce qui serait supprimé et la place libérée.
  ipcMain.handle('purge:preview', async (_e, policy) => {
    try {
      if (!config.isConfigured() || !(await getStore().isOnline(config.get().destDev, config.get().destId))) return { error: mt('Le support de sauvegarde est introuvable. Branchez la clé USB.') };
      return await engine.purge({ dest: config.get().destPath, policy: policyOf(policy || config.get().retention), dryRun: true });
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.handle('purge:run', async (_e, policy) => {
    try {
      return await scheduler.purgeNow(policyOf(policy || config.get().retention));
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle('shell:reveal', (_e, { root, rel }) => {
    const p = engine.safeJoin(guardRoot(root).path, rel || '');
    shell.showItemInFolder(p);
  });

  // ----- Décors -----
  ipcMain.handle('skin:list', () => skins.list());
  ipcMain.handle('skin:thumb', (_e, id) => {
    try {
      return skins.thumb(String(id));
    } catch {
      return null;
    }
  });
  ipcMain.handle('skin:image', (_e, id) => skins.image(String(id)));
  ipcMain.handle('skin:set', (_e, id) => {
    id = String(id);
    if (!skins.list().skins.some((s) => s.id === id)) return { error: 'Décor inconnu' };
    config.set({ skin: id });
    return { ok: true };
  });
  ipcMain.handle('skin:add', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Choisir une image de fond',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'bmp'] }],
    });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    try {
      return { skin: skins.add(r.filePaths[0]) };
    } catch (e) {
      return { error: e.message };
    }
  });
  ipcMain.handle('skin:remove', (_e, id) => {
    try {
      skins.remove(String(id));
      return { ok: true };
    } catch (e) {
      return { error: e.message };
    }
  });

  ipcMain.handle('win:minimize', () => win && win.minimize());
  ipcMain.handle('win:close', () => win && win.close());
}

// Dossier de données : repris tel quel depuis le dossier d'une version antérieure (réglages conservés), puis supprimé.
{
  const roaming = app.getPath('appData');
  const dataDir = path.join(roaming, 'Backin-Time');
  const oldDir = path.join(roaming, require('../engine/legacy').LEGACY_DIR);
  try {
    if (fs.existsSync(path.join(oldDir, 'config.json')) && !fs.existsSync(path.join(dataDir, 'config.json'))) {
      fs.cpSync(oldDir, dataDir, { recursive: true, force: false });
      fs.rmSync(oldDir, { recursive: true, force: true });
    }
  } catch { /* on repartira de réglages neufs plutôt que de bloquer le démarrage */ }
  app.setPath('userData', dataDir);
}
// Chaque utilisateur Windows a son propre dossier de sauvegarde sur le support.
engine.Store.user = String(require('os').userInfo().username || 'utilisateur').replace(/[^\w.\- ]/g, '_').slice(0, 64) || 'utilisateur';
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', showWindow);
  app.on('before-quit', () => (quitting = true));
  app.whenReady().then(() => {
    config = new Config(app.getPath('userData'));
    strings.setLangSource(() => (config && config.get().lang) || app.getLocale());
    skins = new Skins(app.getPath('userData'), config);
    scheduler = new Scheduler({
      config,
      prepare: async () => {
        const on = (id) => config.get().sources.find((q) => q.id === id && q.enabled !== false);
        if (on(EXTRAS_ID)) await stageExtras(on(EXTRAS_ID).path);
        if (on(BIN_ID)) await stageRecycleBin(on(BIN_ID).path);
      },
      onProgress: (p) => send({ type: 'progress', ...p }),
      onDone: (r) => send({ type: 'backup-done', ...r }),
      onState: (s) => {
        if ('online' in s) trayState.online = !!s.online;
        // Disque de sauvegarde chiffré et verrouillé : une action de l'utilisateur est indispensable.
        if (s.locked === true && !trayState.locked) toast('Backin-Time', mt('Le disque de sauvegarde est verrouillé (BitLocker). Cliquez ici pour le déverrouiller.'), showWindow);
        if ('locked' in s) trayState.locked = !!s.locked;
        if ('running' in s) setRunning(!!s.running);
        updateTray();
        send({ type: 'state', ...s });
      },
      onPurged: (r) => send({ type: 'purged', ...r }),
    });
    if (process.platform === 'win32') app.setAppUserModelId('app.backintime.desktop');
    // Service de fond discret : priorité CPU/disque réduite pour ne jamais gêner l'utilisateur.
    try { os.setPriority(process.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
    registerIpc();
    createTray();
    if (!process.argv.includes('--hidden') || !config.isConfigured()) createWindow();
    scheduler.start();
  });
  // L'application reste vivante dans la zone de notification.
  app.on('window-all-closed', () => {
    if (quitting || !config || !config.isConfigured() || !tray) app.quit();
  });
}
