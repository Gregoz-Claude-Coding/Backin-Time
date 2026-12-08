'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (arg) => ipcRenderer.invoke(channel, arg);

contextBridge.exposeInMainWorld('api', {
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
    const h = (_e, msg) => cb(msg);
    ipcRenderer.on('app:event', h);
    return () => ipcRenderer.removeListener('app:event', h);
  },
});
