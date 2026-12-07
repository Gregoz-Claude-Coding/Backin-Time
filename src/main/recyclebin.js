'use strict';
// Corbeille Windows : copie de travail (liens physiques quand c'est possible, sinon copie plafonnée)
// rangée par emplacement d'origine : <lecteur>/<chemin d'origine>/<nom>, pour pouvoir restaurer au bon endroit.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const BIN_ID = 'corbeille';
const BIN_LABEL = 'Corbeille';
const COPY_CAP = 1024 * 1024 * 1024; // au plus 1 Go copié (les liens physiques ne coûtent rien)

const PS = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference='SilentlyContinue';" +
  "$sh=New-Object -ComObject Shell.Application;$ns=$sh.Namespace(10);" +
  "if($ns){$ns.Items()|ForEach-Object{ $_.Path + \"`t\" + $_.ExtendedProperty('System.Recycle.DeletedFrom') + \"`t\" + $_.Name }}";

function listBin() {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS],
      { windowsHide: true, timeout: 30000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      (err, out) => resolve(err ? [] : parse(String(out || ''))));
  });
}

/** Lignes « chemin $R \t dossier d'origine \t nom affiché » → éléments. */
function parse(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const [p, from, name] = line.split('\t');
    if (p && from && name) out.push({ src: p.trim(), from: from.trim(), name: name.trim() });
  }
  return out;
}

const bad = /[<>:"|?*\u0000-\u001f]/g;
/** Chemin relatif de rangement : « C:\Users\x\Bureau » → « C/Users/x/Bureau/nom ». */
function layout(from, name, srcPath) {
  const m = /^([a-zA-Z]):[\\/]?(.*)$/.exec(from);
  if (!m) return null; // origine inconnue ou réseau : ignoré
  const ext = path.extname(srcPath);
  const finalName = ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? name + ext : name;
  const parts = m[2].split(/[\\/]/).filter(Boolean).map((x) => x.replace(bad, '_'));
  return [m[1].toUpperCase(), ...parts, finalName.replace(bad, '_')].join('/');
}

async function place(src, dst, state) {
  let st;
  try { st = await fs.promises.stat(src); } catch { return false; }
  await fs.promises.mkdir(path.dirname(dst), { recursive: true });
  if (st.isDirectory()) {
    let size = 0;
    const walk = async (d) => { for (const e of await fs.promises.readdir(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) await walk(p); else size += (await fs.promises.stat(p).catch(() => ({ size: 0 }))).size; } };
    await walk(src).catch(() => {});
    if (state.copied + size > COPY_CAP) return false;
    await fs.promises.cp(src, dst, { recursive: true, preserveTimestamps: true });
    state.copied += size;
    return true;
  }
  try { await fs.promises.link(src, dst); return true; } catch { /* autre volume : copie */ }
  if (state.copied + st.size > COPY_CAP) return false;
  await fs.promises.copyFile(src, dst);
  await fs.promises.utimes(dst, st.atime, st.mtime);
  state.copied += st.size;
  return true;
}

/** Recrée la copie de travail de la corbeille. Ne lève jamais. */
async function stageRecycleBin(root) {
  try {
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    if (process.platform !== 'win32') return 0;
    const state = { copied: 0 };
    let n = 0;
    for (const it of await listBin()) {
      const rel = layout(it.from, it.name, it.src);
      if (!rel) continue;
      let dst = path.join(root, ...rel.split('/'));
      for (let i = 2; fs.existsSync(dst); i++) { const e = path.extname(dst); dst = dst.slice(0, dst.length - e.length) + ` (${i})` + e; }
      try { if (await place(it.src, dst, state)) n++; } catch { /* élément illisible : ignoré */ }
    }
    return n;
  } catch {
    return 0;
  }
}

module.exports = { BIN_ID, BIN_LABEL, stageRecycleBin, parse, layout };
