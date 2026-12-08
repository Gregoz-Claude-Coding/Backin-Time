'use strict';
const fsp = require('fs').promises;
const path = require('path');
const { Store, goneError } = require('./store');
const { toKey, makeExcluder, DEFAULT_EXCLUDES } = require('./paths');

const CONCURRENCY = 4;
// Un fichier modifié depuis moins de 5 s est probablement en cours d'écriture.
const SETTLE_MS = 5000;
const LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY']);

/**
 * Vrai si un fichier est ouvert par une application de bureautique : Word, Excel et PowerPoint
 * créent à côté un fichier « ~$nom.ext » (nom amputé de 1 à 2 caractères), LibreOffice « .~lock.nom# ».
 */
function openedByOffice(name, siblings) {
  if (siblings.has('.~lock.' + name + '#')) return true;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  for (const sib of siblings) {
    if (!sib.startsWith('~$')) continue;
    const rest = sib.slice(2);
    if (!rest || (ext && !rest.endsWith(ext))) continue;
    if (name.endsWith(rest) && name.length - rest.length <= 2) return true;
  }
  return false;
}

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
  const siblings = new Set(items.map((i) => i.name));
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
      onEntry(key, { t: 'f', busy: openedByOffice(it.name, siblings) }, abs);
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
async function runBackup({ dest, sources, excludes = DEFAULT_EXCLUDES, onProgress = () => {}, now = Date.now, concurrency = CONCURRENCY, baseline = null }) {
  const store = new Store(dest);
  const release = await store.acquireLock('backup');
  try {
    return await backupLocked({ store, sources, excludes, onProgress, now, concurrency, baseline });
  } finally {
    await release();
  }
}

async function backupLocked({ store, sources, excludes, onProgress, now, concurrency, baseline }) {
  await store.init();
  const excluded = makeExcluder(excludes);
  const skipPaths = new Set([path.resolve(store.base)]);

  const metas = await store.listSnapshots();
  // `baseline` : dernier instantané connu du dépôt distant (réseau injoignable). Les fichiers inchangés y sont repris
  // par référence : leur contenu s'y trouve déjà et ne sera pas recopié dans le dépôt d'attente.
  const prev = metas[0] ? await store.loadManifest(metas[0].id) : baseline || null;
  const baseHashes = new Set(baseline ? Object.values(baseline.entries).filter((e) => e.t === 'f').map((e) => e.h) : []);
  const have = async (h, size) => (await store.hasObject(h, size)) || baseHashes.has(h);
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
      else found.push({ key, abs, busy: e.busy });
    }, errors);
  }

  let done = 0;
  let bytes = 0;
  let added = 0;
  let modified = 0;
  const total = found.length;
  onProgress({ phase: 'copy', done, total });

  let skipped = 0;
  const keepOld = (key, abs, code) => {
    // Fichier ouvert, verrouillé ou en cours d'écriture : on n'y touche pas, on garde sa
    // version précédente ; il sera sauvegardé au prochain passage, une fois fermé.
    skipped++;
    errors.push({ path: abs, error: code });
    if (prevEntries[key]) entries[key] = prevEntries[key];
  };
  let gone = false;
  // Le dossier de sauvegarde lui-même doit exister : sous Windows, un retrait brutal peut laisser la racine du lecteur visible.
  const stillThere = () => fsp.stat(store.tmpDir).then(() => true, () => false);
  await pool(found, Math.max(1, concurrency), async ({ key, abs, busy }) => {
    if (gone) return;
    try {
      if (busy) return keepOld(key, abs, 'FICHIER_OUVERT');
      const st = await fsp.stat(abs);
      const old = prevEntries[key];
      if (old && old.t === 'f' && old.s === st.size && old.m === st.mtimeMs && (await have(old.h, old.s))) {
        entries[key] = old;
      } else if (now() - st.mtimeMs < SETTLE_MS && now() >= st.mtimeMs) {
        return keepOld(key, abs, 'FICHIER_EN_COURS');
      } else {
        const r = await store.putFile(abs);
        const st1 = await fsp.stat(abs);
        if (st1.size !== r.size || st1.mtimeMs !== r.mtimeMs) return keepOld(key, abs, 'FICHIER_EN_COURS');
        entries[key] = { t: 'f', h: r.hash, s: r.size, m: r.mtimeMs };
        if (r.isNew) bytes += r.size;
        if (!old || old.t !== 'f') added++;
        else if (old.h !== r.hash) modified++;
      }
    } catch (e) {
      // Clé arrachée en cours de route ? On arrête tout au lieu d'accumuler des erreurs.
      if (!gone && !(await stillThere())) gone = true;
      if (gone) return;
      if (LOCK_CODES.has(e.code)) keepOld(key, abs, 'FICHIER_VERROUILLE');
      else {
        errors.push({ path: abs, error: e.code || e.message });
        if (prevEntries[key]) entries[key] = prevEntries[key];
      }
    }
    done++;
    if (done % 25 === 0 || done === total) onProgress({ phase: 'copy', done, total, file: abs });
  });

  if (gone) throw goneError();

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
    return { changed: false, added, modified, deleted, bytes, skipped, errors };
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
  try {
    await store.writeSnapshot(manifest, meta);
  } catch (e) {
    if (!(await stillThere())) throw goneError();
    throw e;
  }
  onProgress({ phase: 'done', done: total, total });
  return { changed: true, id, added, modified, deleted, bytes, skipped, errors };
}

module.exports = { runBackup, snapshotId, openedByOffice };
