'use strict';
const { execFile } = require('child_process');

let inflight = null;
let lastDiag = '';

/**
 * Lecteurs non système (disques amovibles et fixes). `external` = clé USB / disque USB.
 * Détection par WMI/CIM uniquement (rapide, sans droits administrateur) : type de lecteur 2, ou disque
 * physique relié en USB (InterfaceType / PNPDeviceID USBSTOR…) puis partitions → lettres de lecteur.
 */
const PS_FULL = [
  "$sys=$env:SystemDrive; $usb=@();",
  "try { Get-CimInstance Win32_DiskDrive | Where-Object { $_.InterfaceType -eq 'USB' -or $_.PNPDeviceID -like 'USBSTOR*' -or $_.PNPDeviceID -like 'USB\\*' -or $_.MediaType -like 'Removable*' } | ForEach-Object {",
  "  foreach ($p in @(Get-CimAssociatedInstance -InputObject $_ -ResultClassName Win32_DiskPartition)) { foreach ($l in @(Get-CimAssociatedInstance -InputObject $p -ResultClassName Win32_LogicalDisk)) { $usb += $l.DeviceID } } } } catch {};",
  // Disque physique du système et bus de chaque disque (module Storage) : un disque dur USB en mode UASP s'annonce « SCSI »,
  // pas « USB » ; on le reconnaît alors parce qu'il n'est pas le disque du système.
  "$sysDisk=$null; try { $sysDisk=(Get-Partition -DriveLetter $sys.TrimEnd(':') -ErrorAction Stop).DiskNumber } catch {};",
  "$bus=@{}; try { Get-Disk -ErrorAction Stop | ForEach-Object { $bus[[int]$_.Number]=[string]$_.BusType } } catch {};",
  "$sh=$null; try { $sh = New-Object -ComObject Shell.Application } catch {};",
  "$r=@(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DeviceID -ne $sys -and ($_.DriveType -eq 2 -or $_.DriveType -eq 3) } | ForEach-Object {",
  "  $bl=$null; try { if ($sh) { $bl = $sh.NameSpace($_.DeviceID + '\\').Self.ExtendedProperty('System.Volume.BitLockerProtection') } } catch {}",
  "  $dn=$null; try { $dn=(Get-Partition -DriveLetter $_.DeviceID.TrimEnd(':') -ErrorAction Stop).DiskNumber } catch {}",
  "  $bt=''; if ($dn -ne $null -and $bus.ContainsKey([int]$dn)) { $bt=$bus[[int]$dn] }",
  "  $ext=(($_.DriveType -eq 2) -or ($usb -contains $_.DeviceID) -or (@('USB','1394','SD','MMC') -contains $bt) -or ($dn -ne $null -and $sysDisk -ne $null -and $dn -ne $sysDisk));",
  "  if ($dn -ne $null -and $sysDisk -ne $null -and $dn -eq $sysDisk -and $_.DriveType -ne 2) { $ext=$false }",
  "  [pscustomobject]@{ DeviceID=$_.DeviceID; DriveType=$_.DriveType; VolumeName=$_.VolumeName; Size=$_.Size; FreeSpace=$_.FreeSpace; FileSystem=$_.FileSystem; BitLocker=$bl; Bus=$bt; External=$ext } });",
  "ConvertTo-Json -Compress -InputObject $r",
].join('\n');

// Repli minimal si le script complet échoue sur ce système.
const PS_SIMPLE =
  "$r=@(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DeviceID -ne $env:SystemDrive -and ($_.DriveType -eq 2 -or $_.DriveType -eq 3) } | " +
  "Select-Object DeviceID,DriveType,VolumeName,Size,FreeSpace,FileSystem); ConvertTo-Json -Compress -InputObject $r";

function run(ps) {
  return new Promise((resolve) => {
    // -EncodedCommand (UTF-16LE en base64) : aucun souci de guillemets ni de retours à la ligne.
    const enc = Buffer.from(ps, 'utf16le').toString('base64');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { timeout: 20000, windowsHide: true, maxBuffer: 1 << 20 }, (err, out, errOut) => {
      resolve({ err, out: out || '', errOut: errOut || '' });
    });
  });
}

function parse(out) {
  const text = out.trim();
  if (!text) return null;
  let raw;
  try {
    raw = JSON.parse(text.slice(text.indexOf('[') >= 0 && (text.indexOf('{') < 0 || text.indexOf('[') < text.indexOf('{')) ? text.indexOf('[') : text.indexOf('{')));
  } catch {
    return null;
  }
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((d) => ({
    path: d.DeviceID + '\\',
    letter: d.DeviceID,
    label: d.VolumeName || (d.DriveType === 2 ? 'Clé USB' : 'Disque'),
    removable: d.DriveType === 2,
    // Détail inconnu (script de repli) : on propose le lecteur, certaines clés USB se déclarent « disque fixe ».
    external: d.External === undefined ? true : !!d.External,
    size: Number(d.Size) || 0,
    free: Number(d.FreeSpace) || 0,
    fs: d.FileSystem || '',
    // Lettre présente mais aucun système de fichiers visible : volume verrouillé (BitLocker).
    locked: !d.FileSystem,
    bitlocker: d.BitLocker === undefined || d.BitLocker === null ? (!d.FileSystem ? null : false) : Number(d.BitLocker) !== 0 && Number(d.BitLocker) !== 2,
  }));
}

async function query() {
  const t0 = Date.now();
  let r = await run(PS_FULL);
  let list = r.err ? null : parse(r.out);
  let diag = '';
  if (!list) {
    diag = `script complet : ${r.err ? r.err.message.split('\n')[0] : 'sortie illisible'}${r.errOut ? ' | ' + r.errOut.trim().split('\n')[0] : ''}`;
    r = await run(PS_SIMPLE);
    list = r.err ? null : parse(r.out);
    if (!list) diag += ` ; repli : ${r.err ? r.err.message.split('\n')[0] : 'sortie illisible'}${r.errOut ? ' | ' + r.errOut.trim().split('\n')[0] : ''}`;
    else diag += ' ; repli utilisé';
  }
  lastDiag = `${list ? list.length : 0} lecteur(s) en ${Date.now() - t0} ms${diag ? ' — ' + diag : ''}`;
  return list || [];
}

/**
 * Lecteurs présents, sans PowerShell : instantané (quelques ms). Seule la lettre est connue ;
 * un volume présent mais illisible est signalé « verrouillé » (BitLocker).
 */
async function quickDrives() {
  if (process.platform !== 'win32') return [];
  const fsp = require('fs').promises;
  const sys = String(process.env.SystemDrive || 'C:').toUpperCase();
  const probe = (L) => new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), 800);
    fsp.stat(L + ':\\').then(() => { clearTimeout(t); resolve({ ok: true }); }, (e) => {
      clearTimeout(t);
      resolve(e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? null : { ok: false });
    });
  });
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').filter((L) => L + ':' !== sys && L !== 'A' && L !== 'B');
  const res = await Promise.all(letters.map(probe));
  return letters.map((L, i) => (res[i] ? {
    path: L + ':\\', letter: L + ':', label: '', removable: false, external: true, size: 0, free: 0, fs: '',
    locked: !res[i].ok, bitlocker: res[i].ok ? false : null, quick: true,
  } : null)).filter(Boolean);
}

/** Liste les lecteurs ; les appels simultanés partagent la même requête (évite d'empiler des processus PowerShell). */
function listDrives() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  if (!inflight) inflight = query().finally(() => { inflight = null; });
  return inflight;
}

/** Description technique de la dernière détection (pour aider au dépannage). */
const driveDiag = () => lastDiag || 'Aucune détection effectuée.';

module.exports = { quickDrives, listDrives, listRemovableDrives: listDrives, driveDiag };
