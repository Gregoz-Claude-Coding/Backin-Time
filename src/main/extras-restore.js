'use strict';
const { mt } = require('./strings');
// Remise en place automatique des favoris des navigateurs et de l'accès rapide, dans le profil de l'utilisateur courant.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const CHROMIUM = { Edge: ['Microsoft', 'Edge', 'msedge.exe'], Chrome: ['Google', 'Chrome', 'chrome.exe'], Brave: ['BraveSoftware', 'Brave-Browser', 'brave.exe'], Vivaldi: ['Vivaldi', null, 'vivaldi.exe'], Chromium: ['Chromium', null, 'chromium.exe'] };

const dirs = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } };
const files = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name); } catch { return []; } };

function runningProcesses() {
  return new Promise((resolve) => {
    execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 15000, encoding: 'utf8', maxBuffer: 8 << 20 }, (err, out) => {
      resolve(err ? new Set() : new Set(String(out).split(/\r?\n/).map((l) => (l.split('","')[0] || '').replace(/^"/, '').toLowerCase()).filter(Boolean)));
    });
  });
}

function pinToQuickAccess(list) {
  return new Promise((resolve) => {
    if (!list.length) return resolve(0);
    const q = (s) => "'" + s.replace(/'/g, "''") + "'";
    const ps = `$ErrorActionPreference='SilentlyContinue';$sh=New-Object -ComObject Shell.Application;$n=0;foreach($p in @(${list.map(q).join(',')})){ $f=$sh.Namespace($p); if($f){ $f.Self.InvokeVerb('pintohome'); $n++ } };Write-Output $n`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 60000, encoding: 'utf8' }, (err, out) => resolve(err ? 0 : parseInt(String(out).trim(), 10) || 0));
  });
}

function put(src, dst, report, label) {
  try {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (fs.existsSync(dst)) fs.copyFileSync(dst, dst + '.avant-restauration');
    fs.copyFileSync(src, dst);
    report.done.push(label);
  } catch (e) {
    report.errors.push(`${label} : ${e.code || e.message}`);
  }
}

/**
 * @param {string} tmp  dossier contenant les éléments restaurés (Edge/, Firefox/, Acces-rapide/, Liens/…)
 * @returns {Promise<{done:string[], blocked:string[], errors:string[], pinned:number}>}
 */
async function applyExtras(tmp) {
  const report = { done: [], blocked: [], errors: [], pinned: 0 };
  const local = process.env.LOCALAPPDATA || '';
  const roaming = process.env.APPDATA || '';
  const profile = process.env.USERPROFILE || '';
  const running = await runningProcesses();

  // Chromium (Edge, Chrome, Brave…) : le navigateur doit être fermé, sinon il réécrit ses favoris en quittant.
  for (const name of dirs(tmp).filter((n) => CHROMIUM[n])) {
    const [vendor, product, exe] = CHROMIUM[name];
    if (running.has(exe)) { report.blocked.push(name); continue; }
    const ud = path.join(local, vendor, ...(product ? [product] : []), 'User Data');
    for (const prof of dirs(path.join(tmp, name))) {
      const src = path.join(tmp, name, prof, 'Bookmarks');
      if (fs.existsSync(src)) put(src, path.join(ud, prof, 'Bookmarks'), report, `${name} (${prof})`);
    }
  }

  // Firefox : copie dans le profil de même nom s'il existe ici (sauvegarde interne des favoris + base de données).
  if (dirs(tmp).includes('Firefox')) {
    if (running.has('firefox.exe')) report.blocked.push('Firefox');
    else {
      const pr = path.join(roaming, 'Mozilla', 'Firefox', 'Profiles');
      for (const prof of dirs(path.join(tmp, 'Firefox'))) {
        const dstProf = path.join(pr, prof);
        if (!fs.existsSync(dstProf)) { report.errors.push(mt('{p} : profil absent de ce PC', { p: `Firefox (${prof})` })); continue; }
        for (const f of files(path.join(tmp, 'Firefox', prof))) {
          const dst = /\.jsonlz4$/.test(f) ? path.join(dstProf, 'bookmarkbackups', f) : path.join(dstProf, f);
          put(path.join(tmp, 'Firefox', prof, f), dst, report, `Firefox (${prof})`);
        }
      }
    }
  }

  // Dossier « Liens » du volet de navigation.
  for (const f of files(path.join(tmp, 'Liens'))) put(path.join(tmp, 'Liens', f), path.join(profile, 'Links', f), report, 'Liens');

  // Accès rapide : on épingle de nouveau chaque dossier de la liste (aucun redémarrage de l'Explorateur nécessaire).
  const txt = path.join(tmp, 'Acces-rapide', 'Acces-rapide.txt');
  if (fs.existsSync(txt)) {
    const wanted = fs.readFileSync(txt, 'utf8').replace(/^﻿/, '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
      .filter((p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } });
    report.pinned = await pinToQuickAccess(wanted);
  }
  return report;
}

/** Message lisible pour l'utilisateur. */
function summary(r) {
  const parts = [];
  if (r.pinned) parts.push(mt(r.pinned > 1 ? '{n} dossiers épinglés dans l’accès rapide' : '{n} dossier épinglé dans l’accès rapide', { n: r.pinned }));
  const names = [...new Set(r.done)];
  if (names.length) parts.push(mt('restauré : {x}', { x: names.join(', ') }));
  if (r.blocked.length) parts.push(mt('fermez {x} puis recommencez', { x: r.blocked.join(', ') }));
  if (r.errors.length) parts.push(r.errors.join(' ; '));
  return parts.join(' · ') || mt('Rien à restaurer.');
}

module.exports = { applyExtras, summary };
