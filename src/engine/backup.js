'use strict';
const fsp = require('fs').promises;
const path = require('path');
const { Store } = require('./store');
const { toKey, makeExcluder, DEFAULT_EXCLUDES } = require('./paths');

const CONCURRENCY = 4;

function snapshotId(time) {
  return new Date(time).toISOString().replace(/[:.]/g, '-');
}

async function pool(items, limit, worker) {
  let i = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

/**
 * Parcourt un dossier source. Les liens symboliques sont ignorés.
 * @param {(key:string, entry:object, abs:string)=>void} onEntry
 */
async function walk(srcId, absDir, rel, excluded, skipPaths, onEntry, errors) {
  let items;
  try {
    items = await fsp.readdir(absDir, { withFileTypes: true });
  } catch (e) {
    errors.push({ path: absDir, error: e.code || e.message });
    return;
  }
  for (const it of items) {
    if (excluded(it.name)) continue;
    const abs = path.join(absDir, it.name);
    if (skipPaths.has(path.resolve(abs))) continue;
    const key = toKey(srcId, rel, it.name);
    if (it.isSymbolicLink()) continue;
    if (it.isDirectory()) {
      onEntry(key, { t: 'd' }, abs);
      await walk(srcId, abs, toKey(rel, it.name), excluded, skipPaths, onEntry, errors);
    } else if (it.isFile()) {
      onEntry(key, { t: 'f' }, abs);
    }
  }
}

/**
 * Crée un nouvel instantané incrémental.
 *
 * @param {object} o
 * @param {string} o.dest            dossier du support (ex. "E:\\")
 * @param {{id:string,label:string,path:string}[]} o.sources
 * @param {string[]} [o.excludes]
 * @param {(p:{phase:string,done:number,total:number,file?:string})=>void} [o.onProgress]
 * @returns {Promise<{changed:boolean,id?:string,added:number,modified:number,deleted:number,bytes:number,errors:object[]}>}
 */
async function runBackup({ dest, sources, excludes = DEFAULT_EXCLUDES, onProgress = () => {}, now = Date.now }) {
  const store = new Store(dest);
  const release = await store.acquireLock('backup');
  try {
    return await backupLocked({ store, sources, excludes, onProgress, now });
  } finally {
    await release();
  }
}

async function backupLocked({ store, sources, excludes, onProgress, now }) {
  await store.init();
  const excluded = makeExcluder(excludes);
  const skipPaths = new Set([path.resolve(store.base)]);

  const metas = await store.listSnapshots();
  const prev = metas[0] ? await store.loadManifest(metas[0].id) : null;
  const prevEntries = prev ? prev.entries : {};

  const errors = [];
  const found = []; // {key, abs}
  const entries = {};
  const scannedSources = [];

  onProgress({ phase: 'scan', done: 0, total: 0 });
  for (const src of sources) {
    let ok = true;
    try {
      const st = await fsp.stat(src.path);
      ok = st.isDirectory();
    } catch {
      ok = false;
    }
    if (!ok) {
      // Dossier source introuvable (disque réseau, OneDrive…) : on ne le traite
      // pas comme « tout supprimé », on reconduit l'état précédent.
      errors.push({ path: src.path, error: 'SOURCE_INTROUVABLE' });
      const pfx = src.id + '/';
      for (const [k, v] of Object.entries(prevEntries)) if (k.startsWith(pfx)) entries[k] = v;
      continue;
    }
    scannedSources.push(src);
    await walk(src.id, src.path, '', excluded, skipPaths, (key, e, abs) => {
      if (e.t === 'd') entries[key] = e;
      else found.push({ key, abs });
    }, errors);
  }

  let done = 0;
  let bytes = 0;
  let added = 0;
  let modified = 0;
  const total = found.length;
  onProgress({ phase: 'copy', done, total });

  await pool(found, CONCURRENCY, async ({ key, abs }) => {
    try {
      const st = await fsp.stat(abs);
      const old = prevEntries[key];
      if (old && old.t === 'f' && old.s === st.size && old.m === st.mtimeMs && (await store.hasObject(old.h))) {
        entries[key] = old;
      } else {
        const r = await store.putFile(abs);
        entries[key] = { t: 'f', h: r.hash, s: r.size, m: r.mtimeMs };
        if (r.isNew) bytes += r.size;
        if (!old || old.t !== 'f') added++;
        else if (old.h !== r.hash) modified++;
      }
    } catch (e) {
      errors.push({ path: abs, error: e.code || e.message });
      // fichier verrouillé ou disparu : on garde la version précédente si elle existe
      if (prevEntries[key]) entries[key] = prevEntries[key];
    }
    done++;
    if (done % 25 === 0 || done === total) onProgress({ phase: 'copy', done, total, file: abs });
  });

  let deleted = 0;
  const scanned = new Set(scannedSources.map((s) => s.id));
  for (const [k, v] of Object.entries(prevEntries)) {
    if (!(k in entries) && v.t === 'f' && scanned.has(k.split('/')[0])) deleted++;
  }
  let dirChanges = 0;
  for (const k of Object.keys(entries)) if (entries[k].t === 'd' && !prevEntries[k]) dirChanges++;
  for (const [k, v] of Object.entries(prevEntries)) {
    if (v.t === 'd' && !(k in entries) && scanned.has(k.split('/')[0])) dirChanges++;
  }

  if (prev && added + modified + deleted + dirChanges === 0) {
    onProgress({ phase: 'done', done: total, total });
    return { changed: false, added, modified, deleted, bytes, errors };
  }

  const time = now();
  const id = snapshotId(time);
  const manifest = {
    v: 1,
    id,
    time,
    sources: sources.map((s) => ({ id: s.id, label: s.label, path: s.path })),
    entries,
  };
  const files = Object.values(entries).filter((e) => e.t === 'f');
  const meta = {
    id,
    time,
    files: files.length,
    dirs: Object.keys(entries).length - files.length,
    totalBytes: files.reduce((n, e) => n + e.s, 0),
    added,
    modified,
    deleted,
  };
  await store.writeSnapshot(manifest, meta);
  onProgress({ phase: 'done', done: total, total });
  return { changed: true, id, added, modified, deleted, bytes, errors };
}

module.exports = { runBackup, snapshotId };
