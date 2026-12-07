'use strict';
const { execFile } = require('child_process');

/** Liste les lecteurs amovibles (clés USB, disques externes) sous Windows. */
function listRemovableDrives() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    // Uniquement les supports externes : disques amovibles (type 2) et disques USB (BusType USB),
    // jamais le disque système.
    const psFull =
      "$usb=@(); try { $usb = @(Get-Disk | Where-Object { $_.BusType -eq 'USB' } | Get-Partition | Where-Object { $_.DriveLetter } | ForEach-Object { [string]$_.DriveLetter }) } catch {}; " +
      "$r=@(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DeviceID -ne $env:SystemDrive -and ($_.DriveType -eq 2 -or $usb -contains $_.DeviceID.Substring(0,1)) }); " +
      "$sh=$null; try { $sh = New-Object -ComObject Shell.Application } catch {}; " +
      "$r = @($r | ForEach-Object { $bl=$null; try { if ($sh) { $bl = $sh.NameSpace($_.DeviceID + '\\').Self.ExtendedProperty('System.Volume.BitLockerProtection') } } catch {}; " +
      "[pscustomobject]@{ DeviceID=$_.DeviceID; DriveType=$_.DriveType; VolumeName=$_.VolumeName; Size=$_.Size; FreeSpace=$_.FreeSpace; FileSystem=$_.FileSystem; BitLocker=$bl } }); " +
      "ConvertTo-Json -Compress -InputObject $r";
    // Version simple, sans détection BitLocker : repli si le script complet échoue sur ce système.
    const psSimple =
      "$usb=@(); try { $usb = @(Get-Disk | Where-Object { $_.BusType -eq 'USB' } | Get-Partition | Where-Object { $_.DriveLetter } | ForEach-Object { [string]$_.DriveLetter }) } catch {}; " +
      "$r=@(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DeviceID -ne $env:SystemDrive -and ($_.DriveType -eq 2 -or $usb -contains $_.DeviceID.Substring(0,1)) } | " +
      "Select-Object DeviceID,DriveType,VolumeName,Size,FreeSpace,FileSystem); ConvertTo-Json -Compress -InputObject $r";
    const run = (ps, cb) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 8000, windowsHide: true }, cb);
    const finish = (err, out) => {
      if (err || !out || !out.trim()) return null;
      try {
        const raw = JSON.parse(out);
        if (!raw) return [];
        const list = Array.isArray(raw) ? raw : [raw];
        return list.map((d) => ({
          path: d.DeviceID + '\\',
          letter: d.DeviceID,
          label: d.VolumeName || (d.DriveType === 2 ? 'Clé USB' : 'Disque externe'),
          removable: d.DriveType === 2,
          size: Number(d.Size) || 0,
          free: Number(d.FreeSpace) || 0,
          fs: d.FileSystem || '',
          // Lettre présente mais aucun système de fichiers visible : volume verrouillé (BitLocker).
          locked: !d.FileSystem,
          bitlocker: d.BitLocker === undefined || d.BitLocker === null ? (!d.FileSystem ? null : false) : Number(d.BitLocker) !== 0 && Number(d.BitLocker) !== 2,
        }));
      } catch {
        return null;
      }
    };
    run(psFull, (err, out) => {
      const r = finish(err, out);
      if (r) return resolve(r);
      run(psSimple, (err2, out2) => resolve(finish(err2, out2) || []));
    });
  });
}

module.exports = { listRemovableDrives };
