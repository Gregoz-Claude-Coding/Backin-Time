'use strict';
/**
 * Réplication d'instantanés d'un dépôt vers un autre (clé USB ↔ réseau, dépôt d'attente → réseau).
 * Seuls les instantanés plus récents que le dernier du dépôt cible sont copiés (un instantané purgé
 * volontairement n'est donc jamais recopié), avec les objets qui lui manquent.
 */
const fsp = require('fs').promises;
const crypto = require('crypto');
const path = require('path');
const { goneError } = require('./store');

async function copyObject(from, to, hash, size) {
  const tmp = path.join(to.tmpDir, crypto.randomUUID());
  await fsp.copyFile(from.objectPath(hash), tmp);
  const st = await fsp.stat(tmp);
  if (st.size !== size) { await fsp.rm(tmp, { force: true }); throw new Error('Copie incomplète : ' + hash.slice(0, 8)); }
  const final = to.objectPath(hash);
  await fsp.mkdir(path.dirname(final), { recursive: true });
  try { await fsp.rename(tmp, final); } catch (e) {
    if (await to.hasObject(hash, size)) await fsp.rm(tmp, { force: true }); else throw e;
  }
}

function metaOf(manifest, base = {}) {
  const files = Object.values(manifest.entries).filter((e) => e.t === 'f');
  return { ...base, id: manifest.id, time: manifest.time, files: files.length, dirs: Object.keys(manifest.entries).length - files.length, totalBytes: files.reduce((n, e) => n + e.s, 0) };
}

/**
 * @param {{from:import('./store').Store,to:import('./store').Store,all?:boolean,onProgress?:Function}} o
 *   all : copie aussi les instantanés plus anciens que le dernier de la cible (dépôt d'attente → premier dépôt vide…)
 * @returns {Promise<{snapshots:number,objects:number,bytes:number,dropped:number}>}
 */
async function replicate({ from, to, onProgress = () => {} }) {
  const out = { snapshots: 0, objects: 0, bytes: 0, dropped: 0 };
  const src = await from.listSnapshots();
  if (!src.length) return out;
  const dst = await to.listSnapshots().catch(() => []);
  const have = new Set(dst.map((m) => m.id));
  const latest = dst.length ? dst[0].time : 0;
  const todo = src.filter((m) => !have.has(m.id) && m.time > latest).sort((a, b) => a.time - b.time);
  if (!todo.length) return out;
  const release = await to.acquireLock('replicate');
  try {
    await to.init();
    let n = 0;
    for (const m of todo) {
      const manifest = JSON.parse(JSON.stringify(await from.loadManifest(m.id)));
      const files = Object.entries(manifest.entries).filter(([, e]) => e.t === 'f');
      let dropped = 0;
      for (const [key, e] of files) {
        if (await to.hasObject(e.h, e.s)) continue;
        if (await from.hasObject(e.h, e.s)) {
          try { await copyObject(from, to, e.h, e.s); } catch (err) {
            if (!(await fsp.stat(to.tmpDir).then(() => true, () => false))) throw goneError();
            throw err;
          }
          out.objects++; out.bytes += e.s;
        } else { delete manifest.entries[key]; dropped++; } // contenu introuvable : sera resauvegardé au prochain passage
        if (++n % 20 === 0) onProgress({ phase: 'sync', done: n, total: files.length });
      }
      const meta = metaOf(manifest, await fsp.readFile(path.join(from.snapsDir, m.id + '.meta.json'), 'utf8').then(JSON.parse, () => ({})));
      try { await to.writeSnapshot(manifest, meta); } catch (err) {
        if (!(await fsp.stat(to.tmpDir).then(() => true, () => false))) throw goneError();
        throw err;
      }
      out.snapshots++; out.dropped += dropped;
    }
    return out;
  } finally {
    await release();
  }
}

/** Vide un dépôt d'attente une fois ses instantanés copiés. */
async function clearStore(store) {
  await fsp.rm(store.objectsDir, { recursive: true, force: true });
  await fsp.rm(store.snapsDir, { recursive: true, force: true });
  await fsp.mkdir(store.objectsDir, { recursive: true });
  await fsp.mkdir(store.snapsDir, { recursive: true });
}

module.exports = { replicate, clearStore };
