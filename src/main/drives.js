'use strict';
const { execFile } = require('child_process');

/** Liste les lecteurs amovibles (clés USB, disques externes) sous Windows. */
function listRemovableDrives() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    // Uniquement les supports externes : disques amovibles (type 2) et disques USB (BusType USB),
    // jamais le disque système.
    const ps =
      "$usb=@(); try { $usb = @(Get-Disk | Where-Object { $_.BusType -eq 'USB' } | Get-Partition | Where-Object { $_.DriveLetter } | ForEach-Object { [string]$_.DriveLetter }) } catch {}; " +
      "$r=@(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DeviceID -ne $env:SystemDrive -and ($_.DriveType -eq 2 -or $usb -contains $_.DeviceID.Substring(0,1)) } | " +
      "Select-Object DeviceID,DriveType,VolumeName,Size,FreeSpace,FileSystem); ConvertTo-Json -Compress -InputObject $r";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 8000, windowsHide: true }, (err, out) => {
      if (err || !out.trim()) return resolve([]);
      try {
        const raw = JSON.parse(out);
        if (!raw) return resolve([]);
        const list = Array.isArray(raw) ? raw : [raw];
        resolve(
          list.map((d) => ({
            path: d.DeviceID + '\\',
            letter: d.DeviceID,
            label: d.VolumeName || (d.DriveType === 2 ? 'Clé USB' : 'Disque externe'),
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
