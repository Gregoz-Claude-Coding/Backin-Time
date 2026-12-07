'use strict';
/**
 * Purge : conservation des instantanés et libération d'espace.
 *
 * Politique « intelligente » (comme Time Machine) :
 *   - moins de 24 h : toutes les sauvegardes ;
 *   - moins de 30 jours : la dernière de chaque jour ;
 *   - moins d'un an : la dernière de chaque semaine ;
 *   - au-delà : la dernière de chaque mois.
 * La sauvegarde la plus récente n'est jamais supprimée.
 */
const fsp = require('fs').promises;
const path = require('path');
const { Store } = require('./store');

const DAY = 86400e3;
const ORPHAN_GRACE_MS = 3600e3;

function mondayKey(d) {
  const wd = (d.getDay() + 6) % 7;
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate() - wd);
  return m.getFullYear() + '-' + m.getMonth() + '-' + m.getDate();
}

/**
 * @param {{id:string,time:number}[]} metas  du plus récent au plus ancien
 * @param {{mode?:'smart'|'keep-all', maxAgeDays?:number}} policy
 * @returns {Set<string>} identifiants à conserver
 */
function selectKeep(metas, now, policy = {}) {
  const mode = policy.mode || 'smart';
  const maxAge = Number(policy.maxAgeDays) || 0;
  const keep = new Set();
  const seen = new Set();
  metas.forEach((m, i) => {
    const age = now - m.time;
    if (i > 0 && maxAge > 0 && age > maxAge * DAY) return;
    if (mode === 'keep-all') {
      keep.add(m.id);
      return;
    }
    const d = new Date(m.time);
    let bucket;
    if (age < 30 * DAY) bucket = 'd' + d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
    else if (age < 365 * DAY) bucket = 'w' + mondayKey(d);
    else bucket = 'm' + d.getFullYear() + '-' + d.getMonth();
    if (age < DAY || i === 0) {
      keep.add(m.id);
      seen.add(bucket);
    } else if (!seen.has(bucket)) {
      seen.add(bucket);
      keep.add(m.id);
    }
  });
  return keep;
}

async function defaultFree(dest) {
  const s = await fsp.statfs(dest);
  return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
}

/**
 * Applique la politique de conservation, supprime les fichiers devenus
 * inutiles et, si `targetFreeBytes` est demandé, continue par les plus
 * anciennes sauvegardes jusqu'à retrouver assez de place.
 *
 * @param {object} o
 * @param {string} o.dest
 * @param {{mode?:string,maxAgeDays?:number}} [o.policy]
 * @param {number} [o.targetFreeBytes]  espace libre souhaité (0 = ne pas en libérer davantage)
 * @param {boolean} [o.dryRun]          ne rien supprimer, annoncer ce qui le serait
 * @param {(dest:string)=>Promise<{free:number,total:number}|number>} [o.getFree]
 */
async function purge({ dest, policy = { mode: 'smart' }, targetFreeBytes = 0, now = Date.now(), dryRun = false, getFree = defaultFree, onProgress = () => {} }) {
  const store = new Store(dest);
  const release = dryRun ? async () => {} : await store.acquireLock('purge');
  try {
    const metas = await store.listSnapshots(); // récent → ancien
    onProgress({ phase: 'index', done: 0, total: metas.length });

    // Index des références : empreinte → {nombre de sauvegardes, taille}
    const refs = new Map();
    const perSnap = new Map();
    let done = 0;
    for (const m of metas) {
      const manifest = await store.loadManifest(m.id);
      const hashes = new Set();
      for (const e of Object.values(manifest.entries)) {
        if (e.t !== 'f') continue;
        hashes.add(e.h);
        if (!refs.has(e.h)) refs.set(e.h, { c: 0, s: e.s });
      }
      for (const h of hashes) refs.get(h).c++;
      perSnap.set(m.id, hashes);
      onProgress({ phase: 'index', done: ++done, total: metas.length });
    }

    const deleted = [];
    const toUnlink = []; // objets devenus inutiles
    let freedBytes = 0;
    const alive = new Map(metas.map((m) => [m.id, m]));

    const drop = (m) => {
      alive.delete(m.id);
      deleted.push({ id: m.id, time: m.time });
      for (const h of perSnap.get(m.id)) {
        const r = refs.get(h);
        if (--r.c === 0) {
          toUnlink.push(h);
          freedBytes += r.s;
        }
      }
    };

    // 1. politique de conservation
    const keep = selectKeep(metas, now, policy);
    for (const m of metas) if (!keep.has(m.id)) drop(m);

    // 2. objets orphelins (sauvegarde interrompue), hors période de grâce
    const orphans = [];
    let orphanBytes = 0;
    const objectsDir = store.objectsDir;
    for (const d of await fsp.readdir(objectsDir).catch(() => [])) {
      for (const f of await fsp.readdir(path.join(objectsDir, d)).catch(() => [])) {
        if (refs.has(f)) continue;
        try {
          const st = await fsp.stat(path.join(objectsDir, d, f));
          if (Date.now() - st.mtimeMs < ORPHAN_GRACE_MS) continue;
          orphans.push(f);
          orphanBytes += st.size;
        } catch {
          /* disparu entre-temps */
        }
      }
    }

    // 3. manque de place : on continue par les plus anciennes
    let reclaimed = false;
    let lowSpace = false;
    let space = { free: 0, total: 0 };
    if (targetFreeBytes > 0 || dryRun) {
      const g = await getFree(dest);
      space = typeof g === 'number' ? { free: g, total: 0 } : g;
    }
    const baseFree = space.free;
    if (targetFreeBytes > 0) {
      const oldestFirst = () => [...alive.values()].sort((a, b) => a.time - b.time);
      while (baseFree + freedBytes + orphanBytes < targetFreeBytes && alive.size > 1) {
        drop(oldestFirst()[0]);
        reclaimed = true;
      }
      lowSpace = baseFree + freedBytes + orphanBytes < targetFreeBytes;
    }

    if (!dryRun) {
      // On retire d'abord les sauvegardes (la meta d'abord : elle les rend invisibles),
      // puis les fichiers. En cas d'interruption, les objets restants sont des orphelins.
      for (const d of deleted) {
        await fsp.rm(path.join(store.snapsDir, d.id + '.meta.json'), { force: true });
        await fsp.rm(path.join(store.snapsDir, d.id + '.json.gz'), { force: true });
      }
      let n = 0;
      for (const h of [...toUnlink, ...orphans]) {
        await fsp.rm(store.objectPath(h), { force: true });
        if (++n % 200 === 0) onProgress({ phase: 'delete', done: n, total: toUnlink.length + orphans.length });
      }
      for (const d of await fsp.readdir(objectsDir).catch(() => [])) await fsp.rmdir(path.join(objectsDir, d)).catch(() => {}); // seulement si vide
    }

    let usedBytes = 0;
    for (const r of refs.values()) if (r.c > 0) usedBytes += r.s;
    return {
      dryRun,
      deleted,
      kept: alive.size,
      freedBytes: freedBytes + orphanBytes,
      orphanBytes,
      usedBytes,
      freeBytes: baseFree + (dryRun ? 0 : freedBytes + orphanBytes),
      totalBytes: space.total,
      reclaimed,
      lowSpace,
    };
  } finally {
    await release();
  }
}

module.exports = { purge, selectKeep, defaultFree };
