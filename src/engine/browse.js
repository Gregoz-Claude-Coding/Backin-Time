'use strict';
const fsp = require('fs').promises;
const path = require('path');
const { toKey, safeJoin, makeExcluder, DEFAULT_EXCLUDES } = require('./paths');

/** Vue arborescente d'un manifeste (index parent → enfants construit une fois). */
class SnapshotView {
  constructor(manifest) {
    this.manifest = manifest;
    this.children = new Map();
    for (const key of Object.keys(manifest.entries)) {
      const i = key.lastIndexOf('/');
      const parent = i < 0 ? '' : key.slice(0, i);
      if (!this.children.has(parent)) this.children.set(parent, []);
      this.children.get(parent).push(key);
    }
  }

  source(rootId) {
    return this.manifest.sources.find((s) => s.id === rootId);
  }

  /** Liste le contenu d'un dossier tel qu'il était dans l'instantané. */
  listDir(rootId, rel = '') {
    const dirKey = toKey(rootId, rel);
    const keys = this.children.get(dirKey) || [];
    return keys.map((key) => {
      const e = this.manifest.entries[key];
      const name = key.slice(key.lastIndexOf('/') + 1);
      return e.t === 'd'
        ? { name, rel: toKey(rel, name), isDir: true, size: 0, mtime: 0 }
        : { name, rel: toKey(rel, name), isDir: false, size: e.s, mtime: e.m, hash: e.h };
    });
  }

  entry(key) {
    return this.manifest.entries[key];
  }

  /** Toutes les entrées sous (et y compris) une clé. */
  subtree(key) {
    const out = [];
    const self = this.manifest.entries[key];
    if (self) out.push([key, self]);
    const pfx = key + '/';
    for (const k of Object.keys(this.manifest.entries)) if (k.startsWith(pfx)) out.push([k, this.manifest.entries[k]]);
    return out;
  }
}

/** Liste un dossier du disque réel (vue « Maintenant »). */
async function listLive(source, rel = '', excludes = DEFAULT_EXCLUDES) {
  const excluded = makeExcluder(excludes);
  const dir = safeJoin(source.path, rel);
  let items;
  try {
    items = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const it of items) {
    if (excluded(it.name) || it.isSymbolicLink()) continue;
    if (!it.isDirectory() && !it.isFile()) continue;
    let st;
    try {
      st = await fsp.stat(path.join(dir, it.name));
    } catch {
      continue;
    }
    out.push({
      name: it.name,
      rel: toKey(rel, it.name),
      isDir: it.isDirectory(),
      size: it.isDirectory() ? 0 : st.size,
      mtime: st.mtimeMs,
    });
  }
  return out;
}

/** Marque les éléments d'un instantané qui n'existent plus sur le disque. */
async function annotateMissing(entries, source) {
  await Promise.all(
    entries.map(async (e) => {
      try {
        await fsp.access(safeJoin(source.path, e.rel));
        e.missingNow = false;
      } catch {
        e.missingNow = true;
      }
    })
  );
  return entries;
}

module.exports = { SnapshotView, listLive, annotateMissing };
