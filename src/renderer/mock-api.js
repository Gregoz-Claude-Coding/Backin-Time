'use strict';
/**
 * Simulation de l'API de la coque, utilisée uniquement pour prévisualiser
 * l'interface dans un navigateur (npm run preview). Sans effet dans
 * l'application : window.api existe déjà grâce au preload.
 */
(() => {
  if (window.api) return;
  const now = Date.now();
  const H = 3600e3;
  const snaps = [1, 25, 29, 100, 400, 1500, 2500, 3500].map((hrs, i) => ({
    id: 'mock' + i, time: now - hrs * H, files: 40 + i, dirs: 5, totalBytes: 1e8, added: 0, modified: 0, deleted: 0,
  }));
  // [nom, dossier?, taille, de (instantané le plus récent où il existe) à (le plus ancien)]  — index 0 = disque actuel
  const F = [
    ['Rapport_2026.docx', 0, 48e3, 0, 8], ['Budget_famille.xlsx', 0, 21e3, 0, 8], ['Vacances_Corse', 1, 0, 0, 8],
    ['Notes.txt', 0, 2e3, 0, 7], ['Musique', 1, 0, 0, 8], ['Nouveau_projet.docx', 0, 12e3, 0, 1],
    ['Capture_ecran.png', 0, 340e3, 0, 2], ['Facture_EDF.pdf', 0, 90e3, 3, 7], ['Projet_final.pptx', 0, 5e6, 2, 6],
    ['Photo_mariage.jpg', 0, 2e6, 4, 8], ['Contrat_location.pdf', 0, 150e3, 5, 8],
  ];
  const restored = new Set();
  const cfg = {
    destPath: 'E:\\', skin: 'aurore', intervalMin: 60, autoBackup: true, launchAtLogin: true,
    sources: [
      { id: 'desktop', label: 'Bureau', path: 'C:\\Users\\vous\\Desktop', enabled: true },
      { id: 'documents', label: 'Documents', path: 'C:\\Users\\vous\\Documents', enabled: true },
      { id: 'downloads', label: 'Téléchargements', path: 'C:\\Users\\vous\\Downloads', enabled: true },
      { id: 'pictures', label: 'Images', path: 'C:\\Users\\vous\\Pictures', enabled: true },
    ],
  };
  const listeners = [];
  let customSkins = [];
  let curSkin = 'aurore';
  let skinDim = 0;
  window.api = {
    getState: async () => ({ config: JSON.parse(JSON.stringify(cfg)), configured: !location.hash.includes('setup'), online: !location.hash.includes('offline'), running: false, version: 'dev', platform: 'mock' }),
    listDrivesQuick: async () => (await window.api.listDrives()).map((d) => ({ path: d.path, letter: d.letter, label: '', external: true, size: 0, free: 0, fs: '', locked: d.locked, quick: true })),
    driveDiag: async () => 'mock',
    testNet: async (p) => (/^(\\\\|[A-Za-z]:)/.test(String(p || '')) ? { ok: true } : { error: 'Chemin réseau injoignable. Vérifiez qu’il est connecté, puis réessayez.' }),
    recoverScan: async (p) => (String(p).includes('vide') ? { dest: p, users: [] } : { dest: p, users: [{ user: 'Marie', id: 'x', protected: true, needsCode: true, owner: { host: 'ANCIEN-PC', user: 'Marie' }, snapshots: 42, latest: Date.now() - 36e5 }, { user: 'Paul', id: 'y', protected: false, needsCode: false, owner: { host: 'ANCIEN-PC', user: 'Paul' }, snapshots: 7, latest: Date.now() - 864e5 }] }),
    recoverTake: async () => ({ ok: true }),
    recoverOpen: async ({ code }) => (code === 'bon-code' || !code ? Object.assign(cfg, { storeUser: 'x' }) : { error: 'Code de réplication incorrect.' }),
    codeStatus: async () => ({ available: true, protected: false }),
    codeSet: async ({ code }) => (code && code.length < 6 ? { error: 'Le code doit contenir au moins 6 caractères.' } : { ok: true }),
    listDrives: async () => (location.hash.includes('nodrive') ? [] : location.hash.includes('locked') && !window.__unlocked ? [{ path: 'E:\\', letter: 'E:', label: 'DISQUE_CHIFFRE', removable: false, external: true, size: 0, free: 0, fs: '', locked: true, bitlocker: true }] : [{ path: 'E:\\', letter: 'E:', label: location.hash.includes('locked') ? 'DISQUE_CHIFFRE' : 'CLE_USB', removable: true, external: true, size: 128e9, free: 96e9, fs: 'exFAT', locked: false }]),
    unlockDrive: async () => { setTimeout(() => { window.__unlockReady = true; }, 100); return { ok: true }; },
    pickFolder: async () => 'D:\\Sortie',
    saveConfig: async (p) => { if ('skinDim' in p) skinDim = p.skinDim; return Object.assign(cfg, p); },
    backupNow: async () => ({ changed: false }),
    listSnapshots: async () => (location.hash.includes('offline') ? { online: false, snapshots: [] } : { online: true, snapshots: snaps }),
    listDir: async ({ snapshotId, root, rel }) => {
      if (root !== 'desktop' || rel) return rel ? [{ name: 'photo-01.jpg', rel: rel + '/photo-01.jpg', isDir: false, size: 2e6, mtime: now - 90 * H }] : [];
      const idx = snapshotId ? snaps.findIndex((s) => s.id === snapshotId) + 1 : 0;
      return F.filter(([n, , , a, b]) => idx >= a && idx <= b || (idx === 0 && restored.has(n)))
        .map(([n, d, s]) => ({ name: n, rel: n, isDir: !!d, size: s, mtime: now - (idx + 1) * 5 * H, missingNow: idx > 0 && !(0 >= F.find((f) => f[0] === n)[3] && 0 <= F.find((f) => f[0] === n)[4]) && !restored.has(n) }));
    },
    thumb: async () => null,
    restorePreflight: async () => ({ files: 1, conflicts: 0, identical: 0 }),
    restore: async ({ items }) => { items.forEach((i) => restored.add(i.rel)); return { restored: items.length, replaced: 0, kept: 0, skipped: 0, errors: [] }; },
    purgePreview: async () => ({ dryRun: true, deleted: [{ id: 'a', time: now - 3500 * H }, { id: 'b', time: now - 2500 * H }], kept: 6, freedBytes: 3.2e9, usedBytes: 14e9, freeBytes: 96e9, totalBytes: 128e9, orphanBytes: 0 }),
    purgeRun: async () => ({ deleted: [{ id: 'a' }, { id: 'b' }], kept: 6, freedBytes: 3.2e9 }),
    skins: async () => ({ skins: [{ id: 'aurore', label: 'Aurore', file: 'aurore.jpg' }, { id: 'lune', label: 'Lune', file: 'lune.jpg' }, { id: 'nebuleuse', label: 'Nébuleuse', file: 'nebuleuse.jpg' }, { id: 'desert', label: 'Désert', file: 'desert.jpg' }, { id: 'ocean', label: 'Océan', file: 'ocean.jpg' }, { id: 'foret', label: 'Forêt', file: 'foret.jpg' }, { id: 'temps', label: 'Tunnel du temps', file: 'temps.jpg' }, { id: 'feerique', label: 'Forêt féerique', file: 'feerique.jpg' }, { id: 'horloge', label: 'Horloge mécanique', file: 'horloge.jpg' }, { id: 'cristal', label: 'Cristal', file: 'cristal.jpg' }, { id: 'galaxie', label: 'Galaxie', file: 'galaxie.jpg' }, ...customSkins], current: curSkin, dim: skinDim }),
    skinThumb: async (id) => { const b = customSkins.find((c) => c.id === id); return b ? b.url : '../../assets/skins/' + ({ aurore: 'aurore', lune: 'lune', nebuleuse: 'nebuleuse', desert: 'desert', ocean: 'ocean', foret: 'foret' }[id]) + '.jpg'; },
    skinImage: async (id) => customSkins.find((c) => c.id === id).url,
    skinSet: async (id) => { curSkin = id; return { ok: true }; },
    skinAdd: async () => { const id = 'custom-' + (customSkins.length + 1) + 'abcdef'; const c = document.createElement('canvas'); c.width = 320; c.height = 180; const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 320, 180); g.addColorStop(0, '#ff7a59'); g.addColorStop(1, '#3a1c71'); x.fillStyle = g; x.fillRect(0, 0, 320, 180); const url = c.toDataURL('image/jpeg'); customSkins.push({ id, label: 'Mon image', custom: true, url }); curSkin = id; return { skin: { id } }; },
    skinRemove: async (id) => { customSkins = customSkins.filter((c) => c.id !== id); if (curSkin === id) curSkin = 'aurore'; return { ok: true }; },
    reveal: async () => {}, minimize: async () => {}, close: async () => {},
    onEvent: (cb) => { listeners.push(cb); return () => {}; },
  };
})();
