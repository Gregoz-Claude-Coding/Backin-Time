'use strict';
// Favoris des navigateurs + « Accès rapide » de l'Explorateur : on en fait une copie de travail
// (dossier « staging » dans les données de l'application) que le moteur sauvegarde comme un dossier ordinaire.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const EXTRAS_ID = 'extras';
const EXTRAS_LABEL = 'Favoris et accès rapide';

const CHROMIUM = [
  ['Edge', 'Microsoft/Edge'],
  ['Chrome', 'Google/Chrome'],
  ['Brave', 'BraveSoftware/Brave-Browser'],
  ['Vivaldi', 'Vivaldi'],
  ['Chromium', 'Chromium'],
];

const safe = (s) => String(s).replace(/[^\w.\- ]/g, '_');
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const dirs = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } };
async function copy(src, dst) {
  try { fs.mkdirSync(path.dirname(dst), { recursive: true }); await fs.promises.copyFile(src, dst); return true; } catch { return false; }
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Export HTML « Netscape » (importable dans tous les navigateurs) à partir du fichier Bookmarks de Chromium. */
function chromiumToHtml(json) {
  const out = ['<!DOCTYPE NETSCAPE-Bookmark-file-1>', '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', '<TITLE>Favoris</TITLE>', '<H1>Favoris</H1>', '<DL><p>'];
  const walk = (n) => {
    if (!n) return;
    if (n.type === 'url') out.push(`<DT><A HREF="${esc(n.url)}">${esc(n.name || n.url)}</A>`);
    else if (Array.isArray(n.children)) {
      out.push(`<DT><H3>${esc(n.name || '')}</H3>`, '<DL><p>');
      n.children.forEach(walk);
      out.push('</DL><p>');
    }
  };
  const roots = (json && json.roots) || {};
  for (const k of Object.keys(roots)) if (roots[k] && typeof roots[k] === 'object' && roots[k].children) walk(roots[k]);
  out.push('</DL><p>');
  return out.join('\n');
}

async function stageChromium(root, local) {
  let n = 0;
  for (const [name, rel] of CHROMIUM) {
    const ud = path.join(local, ...rel.split('/'), 'User Data');
    for (const prof of dirs(ud)) {
      if (prof !== 'Default' && !/^Profile \d+$/.test(prof)) continue;
      const f = path.join(ud, prof, 'Bookmarks');
      if (!exists(f)) continue;
      const base = path.join(root, safe(name), safe(prof));
      if (await copy(f, path.join(base, 'Bookmarks'))) {
        n++;
        try { fs.writeFileSync(path.join(base, 'favoris.html'), chromiumToHtml(JSON.parse(fs.readFileSync(f, 'utf8')))); } catch { /* export lisible facultatif */ }
      }
    }
  }
  return n;
}

async function stageFirefox(root, roaming) {
  let n = 0;
  const pr = path.join(roaming, 'Mozilla', 'Firefox', 'Profiles');
  for (const prof of dirs(pr)) {
    const base = path.join(root, 'Firefox', safe(prof));
    const bb = path.join(pr, prof, 'bookmarkbackups');
    let last = null;
    try { last = fs.readdirSync(bb).filter((x) => /\.jsonlz4$/.test(x)).sort().pop(); } catch { /* aucune sauvegarde interne */ }
    if (last && (await copy(path.join(bb, last), path.join(base, last)))) n++;
    // places.sqlite = favoris + historique ; copie « au mieux » (Firefox peut le tenir ouvert).
    for (const f of ['places.sqlite', 'places.sqlite-wal']) if (exists(path.join(pr, prof, f)) && (await copy(path.join(pr, prof, f), path.join(base, f)))) n++;
  }
  return n;
}

const QA_PS = "$ErrorActionPreference='SilentlyContinue';$sh=New-Object -ComObject Shell.Application;$ns=$sh.Namespace('shell:::{679f85cb-0220-4080-b29b-5540cc05aab6}');if($ns){$ns.Items()|ForEach-Object{$_.Path}}";
function quickAccessList() {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', QA_PS], { windowsHide: true, timeout: 20000, encoding: 'utf8' }, (err, out) => resolve(err ? '' : String(out || '')));
  });
}

async function stageQuickAccess(root, roaming) {
  let n = 0;
  const rec = path.join(roaming, 'Microsoft', 'Windows', 'Recent');
  const id = 'f01b4d95cf55d32a';
  if (await copy(path.join(rec, 'AutomaticDestinations', `${id}.automaticDestinations-ms`), path.join(root, 'Acces-rapide', `${id}.automaticDestinations-ms`))) n++;
  if (await copy(path.join(rec, 'CustomDestinations', `${id}.customDestinations-ms`), path.join(root, 'Acces-rapide', `${id}.customDestinations-ms`))) n++;
  const list = (await quickAccessList()).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (list.length) {
    fs.mkdirSync(path.join(root, 'Acces-rapide'), { recursive: true });
    fs.writeFileSync(path.join(root, 'Acces-rapide', 'Acces-rapide.txt'), '﻿' + list.join('\r\n') + '\r\n');
    n++;
  }
  // Dossier « Liens » (favoris du volet de navigation).
  const links = path.join(process.env.USERPROFILE || '', 'Links');
  try {
    for (const f of fs.readdirSync(links)) if (/\.lnk$/i.test(f) && (await copy(path.join(links, f), path.join(root, 'Liens', f)))) n++;
  } catch { /* pas de dossier Liens */ }
  return n;
}

/** Recrée la copie de travail. Ne lève jamais : un échec ne doit pas bloquer la sauvegarde des fichiers. */
async function stageExtras(root) {
  if (process.platform !== 'win32') { fs.mkdirSync(root, { recursive: true }); return 0; }
  try {
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    const local = process.env.LOCALAPPDATA || '';
    const roaming = process.env.APPDATA || '';
    const [a, b, c] = await Promise.all([stageChromium(root, local), stageFirefox(root, roaming), stageQuickAccess(root, roaming)]);
    return a + b + c;
  } catch {
    return 0;
  }
}

module.exports = { EXTRAS_ID, EXTRAS_LABEL, stageExtras, chromiumToHtml };
