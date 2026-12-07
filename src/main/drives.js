'use strict';
const { execFile } = require('child_process');

/** Liste les lecteurs amovibles (clés USB, disques externes) sous Windows. */
function listRemovableDrives() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    const ps =
      'Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -eq 2 -or $_.DriveType -eq 3 } | ' +
      'Select-Object DeviceID,DriveType,VolumeName,Size,FreeSpace,FileSystem | ConvertTo-Json -Compress';
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 8000, windowsHide: true }, (err, out) => {
      if (err || !out.trim()) return resolve([]);
      try {
        const raw = JSON.parse(out);
        const list = Array.isArray(raw) ? raw : [raw];
        resolve(
          list.map((d) => ({
            path: d.DeviceID + '\\',
            letter: d.DeviceID,
            label: d.VolumeName || (d.DriveType === 2 ? 'Disque amovible' : 'Disque local'),
            removable: d.DriveType === 2,
            size: Number(d.Size) || 0,
            free: Number(d.FreeSpace) || 0,
            fs: d.FileSystem || '',
          }))
        );
      } catch {
        resolve([]);
      }
    });
  });
}

module.exports = { listRemovableDrives };
