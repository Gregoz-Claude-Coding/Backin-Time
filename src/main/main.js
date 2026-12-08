'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, Notification } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Config, normalizeNetPath } = require('./config');
const { Scheduler } = require('./scheduler');
const strings = require('./strings');
const { mt } = strings;
const { listRemovableDrives, quickDrives, driveDiag } = require('./drives');
const engine = require('../engine');
const { Skins } = require('./skins');
const imaging = require('./imaging');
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

function getStore(dest) {
  if (!store || storeDest !== dest) {
    storeDest = dest;
    store = new engine.Store(dest);
  }
  return store;
}

/** Dépôt consulté par l'interface : la clé si elle est branchée, sinon le chemin réseau (null si aucun n'est joignable). */
async function activeStore() {
  const dest = await scheduler.activeDest();
  return dest ? getStore(dest) : null;
}

function send(msg) {
  if (win && !win.isDestroyed()) win.webContents.send('app:event', msg);
}

const NET_EX = { a: 'Z:\\', b: '\\\\serveur\\partage\\dossier' };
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
    const status = c.destPath ? await getStore(c.destPath).probe(c.destDev, c.destId) : 'absent';
    const netOnline = (await scheduler.netStatus()) === 'ok';
    const online = status === 'ok' || netOnline;
    return {
      config: c,
      netOnline,
      pending: await scheduler.countPending(),
      locked: status === 'locked' && !netOnline,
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
    for (const k of ['destPath', 'destLabel', 'lang', 'sources', 'skin', 'intervalMin', 'autoBackup', 'launchAtLogin', 'retention', 'autoReclaim', 'wheelSens', 'skinDim', 'sounds', 'netEnabled', 'netPath', 'spoolPath']) if (k in patch) allowed[k] = patch[k];
    if (Array.isArray(allowed.sources)) allowed.sources = allowed.sources.map((x) => (x && x.id === EXTRAS_ID ? { ...x, path: extrasDir() } : x && x.id === BIN_ID ? { ...x, path: binDir() } : x));
    // Chemin réseau : lettre de lecteur ou chemin absolu (UNC…) ; le disque système n'est pas une destination.
    if ('netPath' in allowed) {
      allowed.netPath = normalizeNetPath(allowed.netPath);
      if (allowed.netEnabled && !allowed.netPath) return { error: mt('Saisissez un chemin réseau absolu (lecteur « {a} » ou « {b} »).', NET_EX) };
      if (process.platform === 'win32' && allowed.netPath && !/^[\\/]{2}/.test(allowed.netPath) && (process.env.SystemDrive || 'C:').toUpperCase() === allowed.netPath.slice(0, 2).toUpperCase()) return { error: mt('Le disque système ne peut pas servir de support de sauvegarde : branchez une clé USB ou un disque externe.') };
    }
    if ('spoolPath' in allowed) allowed.spoolPath = normalizeNetPath(allowed.spoolPath);
    const noUsb = 'destPath' in allowed && !String(allowed.destPath || '').trim();
    if (noUsb) { allowed.destPath = ''; allowed.destDev = ''; allowed.destId = ''; allowed.destLabel = ''; }
    const willNet = 'netEnabled' in allowed ? allowed.netEnabled && allowed.netPath : config.get().netEnabled;
    if (noUsb && !willNet) return { error: mt('Choisissez un support de sauvegarde : clé USB ou chemin réseau.') };
    if ('destPath' in allowed && !noUsb) {
      const m = /^([a-zA-Z]):/.exec(String(allowed.destPath || ''));
      if (process.platform === 'win32') {
        if (!m) return { error: mt('Choisissez la lettre d’un lecteur externe (clé USB ou disque externe).') };
        if ((process.env.SystemDrive || 'C:').toUpperCase() === m[1].toUpperCase() + ':') return { error: mt('Le disque système ne peut pas servir de support de sauvegarde : branchez une clé USB ou un disque externe.') };
      }
      allowed.destPath = m ? m[1].toUpperCase() + ':\\' : String(allowed.destPath || '');
      try { allowed.destDev = String(fs.statSync(allowed.destPath, { bigint: true }).dev); } catch (e) { return { error: e && e.code === 'ENOENT' ? mt('Ce lecteur est introuvable. Branchez la clé USB puis réessayez.') : mt('Ce lecteur est verrouillé ou illisible (BitLocker ?). Déverrouillez-le dans Windows puis réessayez.') }; }
    }
    // Nouveau disque choisi : on adopte l'empreinte de son dossier de sauvegarde s'il en a un (sinon elle sera apprise à la première sauvegarde).
    if ('destPath' in allowed && allowed.destPath) allowed.destId = await engine.Store.ensureId(allowed.destPath).catch(() => '');
    const c = config.set(allowed);
    store = null;
    if ('lang' in allowed) { buildTrayMenu(); updateTray(); }
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!c.launchAtLogin, args: ['--hidden'] });
    return c;
  });

  // Test d'un chemin réseau : joignable, dossier, et écriture possible.
  ipcMain.handle('net:test', async (_e, p) => {
    const dir = normalizeNetPath(p);
    if (!dir) return { error: mt('Saisissez un chemin réseau absolu (lecteur « {a} » ou « {b} »).', NET_EX) };
    try {
      const st = await Promise.race([fs.promises.stat(dir), new Promise((_r, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), 8000))]);
      if (!st.isDirectory()) return { error: mt('Ce chemin n’est pas un dossier.') };
      const probe = path.join(dir, '.backin-time-test-' + process.pid);
      await fs.promises.writeFile(probe, 'ok');
      await fs.promises.rm(probe, { force: true });
      return { ok: true };
    } catch (e) {
      return { error: e.code === 'ENOENT' || e.code === 'ETIMEDOUT' ? mt('Chemin réseau injoignable. Vérifiez qu’il est connecté, puis réessayez.') : mt('Ce dossier est refusé en écriture ({code}). Vérifiez vos droits sur le partage.', { code: e.code || e.message }) };
    }
  });

  // ---------- Récupération sur un autre PC et code de réplication ----------
  const rootOf = (p) => { const m = /^([a-zA-Z]):/.exec(String(p || '')); return m && String(p).length <= 3 ? m[1].toUpperCase() + ':\\' : normalizeNetPath(p); };

  /** Cherche les sauvegardes présentes sur un support (clé ou chemin réseau). */
  ipcMain.handle('recover:scan', async (_e, p) => {
    const dest = rootOf(p);
    if (!dest) return { error: mt('Saisissez un chemin réseau absolu (lecteur « {a} » ou « {b} »).', NET_EX) };
    try {
      await fs.promises.stat(dest);
    } catch {
      return { error: mt('Chemin réseau injoignable. Vérifiez qu’il est connecté, puis réessayez.') };
    }
    try {
      const users = (await engine.listUsers(dest)).map((u) => ({ ...u, needsCode: engine.needsCode(u, SESSION_USER) }));
      return { dest, users };
    } catch (e) {
      return e.code === 'DENIED' ? { dest, denied: true, users: [] } : { error: e.message };
    }
  });

  // Droits NTFS d'un autre PC / d'une autre installation : reprise de propriété (demande l'accord de Windows, UAC).
  ipcMain.handle('recover:take', async (_e, { path: p, user }) => {
    const dest = rootOf(p);
    const dir = path.join(dest, 'Backin-Time');
    if (process.platform !== 'win32' || !dest || !/^[^\\/:*?"<>|]+$/.test(String(user || 'x'))) return { error: mt('Reprise de propriété impossible ici.') };
    const q = (x) => String(x).replace(/'/g, "''");
    const me = `${process.env.USERDOMAIN || ''}\\${process.env.USERNAME || ''}`.replace(/^\\/, '');
    const cmd = `takeown /f "${dir}" /r /d o; icacls "${dir}" /grant "${me}:(OI)(CI)F" /t /c /q`;
    return new Promise((resolve) => {
      require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-Command','${q(cmd)}'`], { windowsHide: true, timeout: 600000 }, (err) => resolve(err ? { error: mt('Reprise de propriété refusée ou impossible. Ouvrez Backin-Time en administrateur.') } : { ok: true }));
    });
  });

  /** Adopte les sauvegardes d'un utilisateur d'un autre PC / d'une autre session : le code est exigé s'il est défini. */
  ipcMain.handle('recover:open', async (_e, { path: p, user, code, kind }) => {
    try {
      const dest = rootOf(p);
      if (!dest || !/^[^\\/:*?"<>|]{1,64}$/.test(String(user || ''))) return { error: mt('Sauvegarde introuvable.') };
      const info = (await engine.listUsers(dest)).find((u) => u.user === user);
      if (!info) return { error: mt('Sauvegarde introuvable.') };
      if (engine.needsCode(info, SESSION_USER) && !(await engine.verifyCode(dest, user, code))) return { error: mt('Code de réplication incorrect.'), badCode: true };
      engine.Store.user = user;
      store = null;
      const patch = { storeUser: user === SESSION_USER ? '' : user };
      if (kind === 'net') Object.assign(patch, { netEnabled: true, netPath: dest });
      else {
        patch.destPath = dest;
        try { patch.destDev = String(fs.statSync(dest, { bigint: true }).dev); } catch { patch.destDev = ''; }
        patch.destId = await engine.Store.ensureId(dest).catch(() => '');
      }
      // Les dossiers sauvegardés viennent du manifeste le plus récent ; le profil de l'ancien utilisateur est remplacé par celui d'ici.
      const st = new engine.Store(dest);
      const [last] = await st.listSnapshots();
      if (last) {
        const man = await st.loadManifest(last.id);
        const prof = process.env.USERPROFILE || '';
        patch.sources = man.sources.map((x) => ({
          id: x.id, label: x.label, enabled: true,
          path: x.id === EXTRAS_ID ? extrasDir() : x.id === BIN_ID ? binDir() : engine.remapProfile(x.path, prof),
        }));
        patch.extrasAsked = true; patch.binAsked = true;
      }
      return config.set(patch);
    } catch (e) {
      engine.Store.user = config.get().storeUser || SESSION_USER;
      return { error: e.message || String(e) };
    }
  });

  ipcMain.handle('code:status', async () => {
    const dest = await scheduler.activeDest();
    return { available: !!dest, protected: dest ? await engine.hasCode(dest, engine.Store.user) : false };
  });
  /** Définit, change ou retire (code vide) le code de réplication sur tous les supports joignables. */
  ipcMain.handle('code:set', async (_e, { code, current }) => {
    try {
      const c = config.get();
      const dests = [];
      if (await scheduler.usbOk()) dests.push(c.destPath);
      if ((await scheduler.netStatus()) === 'ok') { scheduler.netStore(); dests.push(c.netPath); }
      if (!dests.length) return { error: mt('Le support de sauvegarde est introuvable. Branchez la clé USB.') };
      for (const d of dests) await engine.setCode(d, engine.Store.user, { code, current });
      return { ok: true, protected: !!code };
    } catch (e) {
      return { error: e.code === 'BAD_CODE' ? mt('Code actuel incorrect.') : e.code === 'SHORT_CODE' ? mt('Le code doit contenir au moins 6 caractères.') : e.message };
    }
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
    const c = config.get();
    const st = await activeStore();
    const pending = await scheduler.countPending();
    if (!st) {
      const status = c.destPath ? await getStore(c.destPath).probe(c.destDev, c.destId) : 'absent';
      return { online: false, locked: status === 'locked', pending, snapshots: [] };
    }
    return { online: true, pending, netOnline: st.dest === c.netPath, snapshots: await st.listSnapshots() };
  });

  ipcMain.handle('dir:list', async (_e, { snapshotId, root, rel = '' }) => {
    const src = guardRoot(root);
    let entries;
    if (!snapshotId) entries = await engine.listLive(src, rel);
    else {
      const manifest = await (await activeStore()).loadManifest(snapshotId);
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
        const st = await activeStore();
        const manifest = await st.loadManifest(snapshotId);
        const e = manifest.entries[engine.toKey(root, rel)];
        if (!e || e.t !== 'f' || e.s > 25 * 1024 * 1024) return null;
        file = st.objectPath(e.h);
      }
      const png = await imaging.resize({ file, width: 96, format: 'png' });
      return png ? 'data:image/png;base64,' + png.toString('base64') : null;
    } catch {
      return null;
    }
  });

  const targetOf = (t) => {
    if (t && t.mode === 'dir' && t.targetDir) return { mode: 'dir', targetDir: String(t.targetDir) };
    return { mode: 'original' };
  };
  ipcMain.handle('restore:preflight', async (_e, { snapshotId, items, target }) =>
    engine.preflight({ dest: await scheduler.activeDest(), snapshotId, items, target: targetOf(target) })
  );
  ipcMain.handle('restore:run', async (_e, { snapshotId, items, target, conflict }) => {
    const res = await engine.restore({
      dest: await scheduler.activeDest(),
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
      const res = await engine.restore({ dest: await scheduler.activeDest(), snapshotId, items: tops.map((rel) => ({ root: EXTRAS_ID, rel })), target: { mode: 'dir', targetDir: tmp }, conflict: 'replace' });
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
      const dest = config.isConfigured() ? await scheduler.activeDest() : '';
      if (!dest) return { error: mt('Le support de sauvegarde est introuvable. Branchez la clé USB.') };
      if (dest === config.get().netPath) scheduler.netStore();
      return await engine.purge({ dest, policy: policyOf(policy || config.get().retention), dryRun: true });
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
  ipcMain.handle('skin:thumb', async (_e, id) => {
    try {
      return await skins.thumb(String(id));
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
      return { skin: await skins.add(r.filePaths[0]) };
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
const SESSION_USER = String(require('os').userInfo().username || 'utilisateur').replace(/[^\w.\- ]/g, '_').slice(0, 64) || 'utilisateur';
engine.Store.user = SESSION_USER;
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', showWindow);
  app.on('before-quit', () => (quitting = true));
  app.whenReady().then(() => {
    config = new Config(app.getPath('userData'));
    // Récupération sur un autre PC : on peut avoir adopté le dossier d'un autre utilisateur du support.
    if (config.get().storeUser) engine.Store.user = config.get().storeUser;
    strings.setLangSource(() => (config && config.get().lang) || app.getLocale());
    skins = new Skins(app.getPath('userData'), config);
    scheduler = new Scheduler({
      config,
      spoolDir: path.join(app.getPath('userData'), 'attente'),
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
