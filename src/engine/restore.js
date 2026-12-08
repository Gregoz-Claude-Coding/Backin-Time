'use strict';
const { remapProfile } = require('./recovery');
const fsp = require('fs').promises;
const path = require('path');
const { Store } = require('./store');
const { SnapshotView } = require('./browse');
const { toKey, safeJoin, assertSafeRel } = require('./paths');

/**
 * Prépare la liste des fichiers à restaurer.
 * @param {{root:string, rel:string}[]} items   éléments choisis (fichiers ou dossiers)
 * @param {{mode:'original'|'dir', targetDir?:string}} target
 */
/** Corbeille : « C/Users/x/Bureau/a.txt » → « C:\\Users\\x\\Bureau\\a.txt » (emplacement d'origine). */
function binOriginal(rel) {
  const parts = rel.split('/');
  if (!/^[A-Z]$/.test(parts[0]) || parts.length < 2) throw new Error('Emplacement d\'origine inconnu : ' + rel);
  return path.win32.join(parts[0] + ':\\', ...assertSafeRel(parts.slice(1).join('/')));
}

function plan(manifest, items, target) {
  const view = new SnapshotView(manifest);
  const dirs = new Set();
  const files = [];
  for (const it of items) {
    assertSafeRel(it.rel);
    const src = view.source(it.root);
    if (!src) throw new Error('Source inconnue: ' + it.root);
    const topKey = toKey(it.root, it.rel);
    if (!view.entry(topKey)) throw new Error('Introuvable dans l\'instantané: ' + topKey);
    const parentRel = it.rel.includes('/') ? it.rel.slice(0, it.rel.lastIndexOf('/')) : '';
    for (const [key, e] of view.subtree(topKey)) {
      const relFromRoot = key.slice(it.root.length + 1);
      let dst;
      if (target.mode === 'original') dst = it.root === 'corbeille' ? binOriginal(relFromRoot) : safeJoin(remapProfile(src.path, process.env.USERPROFILE), relFromRoot);
      else {
        const relFromParent = parentRel ? relFromRoot.slice(parentRel.length + 1) : relFromRoot;
        dst = safeJoin(target.targetDir, relFromParent);
      }
      if (e.t === 'd') dirs.add(dst);
      else files.push({ key, dst, hash: e.h, size: e.s, mtime: e.m });
    }
  }
  return { dirs: [...dirs], files };
}

async function exists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

/** Compte les fichiers déjà présents à destination (pour proposer le choix à l'utilisateur). */
async function preflight({ dest, snapshotId, items, target }) {
  const store = new Store(dest);
  const manifest = await store.loadManifest(snapshotId);
  const p = plan(manifest, items, target);
  let conflicts = 0;
  let identical = 0;
  for (const f of p.files) {
    try {
      const st = await fsp.stat(f.dst);
      if (st.size === f.size && Math.abs(st.mtimeMs - f.mtime) < 2) identical++;
      else conflicts++;
    } catch {
      /* absent : pas de conflit */
    }
  }
  return { files: p.files.length, conflicts, identical };
}

function keepBothName(dst, stamp, n = 1) {
  const ext = path.extname(dst);
  const base = dst.slice(0, dst.length - ext.length);
  return `${base} (restauré ${stamp}${n > 1 ? ' ' + n : ''})${ext}`;
}

/**
 * Restaure des éléments d'un instantané.
 * @param {'replace'|'keep-both'|'skip'} conflict
 */
async function restore({ dest, snapshotId, items, target, conflict = 'keep-both', onProgress = () => {}, now = () => new Date() }) {
  const store = new Store(dest);
  const manifest = await store.loadManifest(snapshotId);
  const p = plan(manifest, items, target);
  const stamp = now().toISOString().slice(0, 10);
  const result = { restored: 0, replaced: 0, kept: 0, skipped: 0, errors: [] };

  for (const d of p.dirs) await fsp.mkdir(d, { recursive: true });

  let done = 0;
  for (const f of p.files) {
    try {
      let dst = f.dst;
      let existed = false;
      try {
        const st = await fsp.stat(dst);
        existed = true;
        if (st.size === f.size && Math.abs(st.mtimeMs - f.mtime) < 2) {
          result.skipped++;
          done++;
          continue;
        }
      } catch {
        /* absent */
      }
      if (existed) {
        if (conflict === 'skip') {
          result.skipped++;
          done++;
          continue;
        }
        if (conflict === 'keep-both') {
          let n = 1;
          while (await exists(keepBothName(dst, stamp, n))) n++;
          dst = keepBothName(dst, stamp, n);
          result.kept++;
        } else result.replaced++;
      } else result.restored++;

      await fsp.mkdir(path.dirname(dst), { recursive: true });
      const tmp = dst + '.backintime-tmp';
      await fsp.copyFile(store.objectPath(f.hash), tmp);
      if ((await fsp.stat(tmp)).size !== f.size) throw Object.assign(new Error('Copie incomplète'), { code: 'COPIE_INCOMPLETE' });
      await fsp.utimes(tmp, new Date(f.mtime), new Date(f.mtime));
      await fsp.rename(tmp, dst);
    } catch (e) {
      await fsp.rm(f.dst + '.backintime-tmp', { force: true }).catch(() => {});
      result.errors.push({ path: f.dst, error: e.code || e.message });
      // Support retiré pendant la restauration : inutile de continuer.
      if (!(await fsp.stat(dest).then(() => true, () => false))) {
        result.aborted = 'SUPPORT_RETIRE';
        break;
      }
    }
    done++;
    onProgress({ done, total: p.files.length });
  }
  return result;
}

module.exports = {
  binOriginal, plan, preflight, restore };
