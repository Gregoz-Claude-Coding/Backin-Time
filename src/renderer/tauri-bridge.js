// Pont entre l'interface et la coque Tauri : expose le même `window.api` que preload.js (Electron).
(function () {
  const T = window.__TAURI__;
  if (!T || window.api) return;
  const call = (ch) => (arg) => T.core.invoke('api', { ch, arg: arg === undefined ? null : arg });
  window.api = {
    getState: call('state:get'),
    listDrivesQuick: call('drives:quick'),
    listDrives: call('drives:list'),
    driveDiag: call('drives:diag'),
    unlockDrive: call('drive:unlock'),
    pickFolder: call('dialog:pickFolder'),
    saveConfig: call('config:save'),
    backupNow: call('backup:now'),
    testNet: call('net:test'),
    recoverScan: call('recover:scan'),
    recoverTake: call('recover:take'),
    recoverOpen: call('recover:open'),
    codeStatus: call('code:status'),
    codeSet: call('code:set'),
    listSnapshots: call('snaps:list'),
    listDir: call('dir:list'),
    thumb: call('thumb:get'),
    restorePreflight: call('restore:preflight'),
    restore: call('restore:run'),
    restoreExtras: call('extras:restore'),
    purgePreview: call('purge:preview'),
    purgeRun: call('purge:run'),
    reveal: call('shell:reveal'),
    skins: call('skin:list'),
    skinThumb: call('skin:thumb'),
    skinImage: call('skin:image'),
    skinSet: call('skin:set'),
    skinAdd: call('skin:add'),
    skinRemove: call('skin:remove'),
    minimize: call('win:minimize'),
    close: call('win:close'),
    onEvent: (cb) => {
      let off = null;
      let dead = false;
      T.event.listen('app:event', (e) => cb(e.payload)).then((f) => (dead ? f() : (off = f)));
      return () => {
        dead = true;
        if (off) off();
      };
    },
  };
})();
