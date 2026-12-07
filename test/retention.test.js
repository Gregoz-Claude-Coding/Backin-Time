'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');
const { runBackup, Store, SnapshotView, purge, selectKeep, restore } = require('../src/engine');

const D = 86400e3;
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h, 0, 0).getTime();
const meta = (t) => ({ id: 'id' + t, time: t });
const NOW = at(2026, 12, 7, 18);

test('politique intelligente : tout < 24 h, 1/jour < 1 mois, 1/semaine < 1 an, 1/mois au-delà', () => {
  const metas = [
    // aujourd'hui : tout est gardé
    at(2026, 12, 7, 17), at(2026, 12, 7, 15), at(2026, 12, 7, 10),
    // il y a 3 jours : 3 sauvegardes le même jour -> la plus récente seulement
    at(2026, 12, 4, 20), at(2026, 12, 4, 12), at(2026, 12, 4, 8),
    // il y a 2 mois, même semaine (lun 5 oct → ven 9 oct) -> une seule
    at(2026, 10, 9, 10), at(2026, 10, 7, 10), at(2026, 10, 5, 10),
    // il y a 2 ans, même mois -> une seule
    at(2024, 6, 20, 10), at(2024, 6, 3, 10),
  ].sort((a, b) => b - a).map(meta);
  const keep = selectKeep(metas, NOW, { mode: 'smart' });
  const kept = metas.filter((m) => keep.has(m.id)).map((m) => m.time);
  assert.deepEqual(kept, [
    at(2026, 12, 7, 17), at(2026, 12, 7, 15), at(2026, 12, 7, 10),
    at(2026, 12, 4, 20),
    at(2026, 10, 9, 10),
    at(2024, 6, 20, 10),
  ]);
});

test('« tout garder » ne supprime rien ; l\'âge maximal supprime sauf le plus récent', () => {
  const metas = [at(2026, 12, 7), at(2026, 6, 1), at(2024, 1, 1)].map(meta);
  assert.equal(selectKeep(metas, NOW, { mode: 'keep-all' }).size, 3);
  const k = selectKeep(metas, NOW, { mode: 'keep-all', maxAgeDays: 365 });
  assert.deepEqual([...k].sort(), [metas[0].id, metas[1].id].sort());
  const old = [meta(at(2020, 1, 1))];
  assert.equal(selectKeep(old, NOW, { mode: 'smart', maxAgeDays: 30 }).size, 1, 'le plus récent est toujours gardé');
});

async function sandbox() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ft-ret-'));
  const src = path.join(root, 'Docs');
  const usb = path.join(root, 'USB');
  await fsp.mkdir(src);
  await fsp.mkdir(usb);
  return { root, src, usb, sources: [{ id: 'docs', label: 'Docs', path: src }], cleanup: () => fsp.rm(root, { recursive: true, force: true }) };
}
const objectsOf = async (usb) => {
  const out = [];
  const base = path.join(usb, 'Backin-Time', 'objects');
  for (const d of await fsp.readdir(base)) for (const f of await fsp.readdir(path.join(base, d))) out.push(f);
  return out;
};

// Trois sauvegardes à des dates choisies : un fichier "ancien" supprimé, un partagé, un modifié.
async function history(sb) {
  const times = [at(2026, 9, 1), at(2026, 9, 2), at(2026, 9, 3)]; // il y a ~3 mois, 3 jours consécutifs (même semaine)
  await fsp.writeFile(path.join(sb.src, 'ancien.txt'), 'seulement dans la 1re sauvegarde');
  await fsp.writeFile(path.join(sb.src, 'partage.txt'), 'dans toutes');
  await fsp.writeFile(path.join(sb.src, 'evolue.txt'), 'v1');
  await runBackup({ dest: sb.usb, sources: sb.sources, now: () => times[0] });
  await fsp.rm(path.join(sb.src, 'ancien.txt'));
  await new Promise((r) => setTimeout(r, 15));
  await fsp.writeFile(path.join(sb.src, 'evolue.txt'), 'v2 plus long');
  await runBackup({ dest: sb.usb, sources: sb.sources, now: () => times[1] });
  await new Promise((r) => setTimeout(r, 15));
  await fsp.writeFile(path.join(sb.src, 'evolue.txt'), 'v3 encore plus long');
  await runBackup({ dest: sb.usb, sources: sb.sources, now: () => times[2] });
  return times;
}

test('purge : supprime les sauvegardes redondantes et uniquement les fichiers devenus orphelins', async () => {
  const sb = await sandbox();
  try {
    await history(sb);
    assert.equal((await objectsOf(sb.usb)).length, 5); // ancien, partage, v1, v2, v3
    const policy = { mode: 'smart' };
    const now = at(2026, 12, 7);
    // Même semaine (lun 31/8 – dim 6/9) : seule la plus récente (3 sept.) est gardée.
    const preview = await purge({ dest: sb.usb, policy, now, dryRun: true, getFree: async () => 1e12 });
    assert.equal(preview.deleted.length, 2);
    assert.equal((await new Store(sb.usb).listSnapshots()).length, 3, 'l\'aperçu ne modifie rien');
    assert.equal((await objectsOf(sb.usb)).length, 5);

    const r = await purge({ dest: sb.usb, policy, now, getFree: async () => 1e12 });
    assert.equal(r.deleted.length, 2);
    assert.equal(r.freedBytes, preview.freedBytes, 'l\'aperçu annonce exactement ce qui est libéré');
    const left = await new Store(sb.usb).listSnapshots();
    assert.equal(left.length, 1);
    assert.equal(left[0].time, at(2026, 9, 3));
    assert.equal((await objectsOf(sb.usb)).length, 2, 'partage.txt et v3 restent ; ancien, v1, v2 supprimés');

    // La sauvegarde conservée reste entièrement restaurable.
    const out = path.join(sb.root, 'Sortie');
    const res = await restore({ dest: sb.usb, snapshotId: left[0].id, items: [{ root: 'docs', rel: 'evolue.txt' }, { root: 'docs', rel: 'partage.txt' }], target: { mode: 'dir', targetDir: out } });
    assert.equal(res.errors.length, 0);
    assert.equal(await fsp.readFile(path.join(out, 'evolue.txt'), 'utf8'), 'v3 encore plus long');
    assert.equal(await fsp.readFile(path.join(out, 'partage.txt'), 'utf8'), 'dans toutes');
  } finally {
    await sb.cleanup();
  }
});

test('purge : une sauvegarde qui suit la purge réutilise ce qui reste et recopie ce qui manque', async () => {
  const sb = await sandbox();
  try {
    await history(sb);
    await purge({ dest: sb.usb, policy: { mode: 'smart' }, now: at(2026, 12, 7), getFree: async () => 1e12 });
    await fsp.writeFile(path.join(sb.src, 'nouveau.txt'), 'neuf');
    const r = await runBackup({ dest: sb.usb, sources: sb.sources, now: () => at(2026, 12, 7, 19) });
    assert.equal(r.changed, true);
    assert.equal(r.added, 1);
    const store = new Store(sb.usb);
    for (const m of await store.listSnapshots()) {
      const view = new SnapshotView(await store.loadManifest(m.id));
      for (const e of view.listDir('docs')) if (!e.isDir) assert.ok(await store.hasObject(e.hash), e.name + ' doit exister sur la clé');
    }
  } finally {
    await sb.cleanup();
  }
});

test('espace insuffisant : supprime les plus anciennes sauvegardes, jamais la plus récente', async () => {
  const sb = await sandbox();
  try {
    await history(sb);
    // Politique « tout garder » ; la clé simule 100 o libres, on exige 150 o.
    const sizes = { free: 100 };
    const r = await purge({ dest: sb.usb, policy: { mode: 'keep-all' }, now: at(2026, 12, 7), targetFreeBytes: 150, getFree: async () => sizes.free });
    assert.ok(r.deleted.length >= 1, 'au moins la plus ancienne est supprimée');
    assert.ok(!r.deleted.some((d) => d.time === at(2026, 9, 3)), 'la plus récente est conservée');
    assert.ok(r.reclaimed, 'indique qu\'il a fallu libérer de la place');
    assert.equal(r.deleted[0].time, at(2026, 9, 1), 'on commence par la plus ancienne');
    assert.ok((await new Store(sb.usb).listSnapshots()).length >= 1);

    // Même avec un objectif impossible, il reste toujours une sauvegarde.
    const r2 = await purge({ dest: sb.usb, policy: { mode: 'keep-all' }, now: at(2026, 12, 7), targetFreeBytes: 1e15, getFree: async () => 0 });
    assert.equal((await new Store(sb.usb).listSnapshots()).length, 1);
    assert.equal(r2.lowSpace, true);
  } finally {
    await sb.cleanup();
  }
});

test('objets orphelins : supprimés, sauf les tout récents (sauvegarde en cours)', async () => {
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.src, 'a.txt'), 'A');
    await runBackup({ dest: sb.usb, sources: sb.sources, now: () => at(2026, 12, 1) });
    const base = path.join(sb.usb, 'Backin-Time', 'objects');
    const mk = async (hash, ageMs) => {
      const dir = path.join(base, hash.slice(0, 2));
      await fsp.mkdir(dir, { recursive: true });
      const f = path.join(dir, hash);
      await fsp.writeFile(f, 'zzzz');
      const t = new Date(Date.now() - ageMs);
      await fsp.utimes(f, t, t);
      return f;
    };
    const vieux = await mk('ab' + '0'.repeat(62), 5 * 3600e3);
    const recent = await mk('cd' + '0'.repeat(62), 60e3);
    const r = await purge({ dest: sb.usb, policy: { mode: 'keep-all' }, now: at(2026, 12, 7), getFree: async () => 1e12 });
    assert.equal(r.orphanBytes, 4);
    await assert.rejects(fsp.access(vieux));
    await fsp.access(recent);
  } finally {
    await sb.cleanup();
  }
});

test('verrou : une purge et une sauvegarde ne peuvent pas s\'exécuter en même temps', async () => {
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.src, 'a.txt'), 'A');
    await runBackup({ dest: sb.usb, sources: sb.sources, now: () => at(2026, 12, 1) });
    const store = new Store(sb.usb);
    const release = await store.acquireLock('test');
    await assert.rejects(purge({ dest: sb.usb, policy: { mode: 'smart' } }), /en cours/);
    await assert.rejects(runBackup({ dest: sb.usb, sources: sb.sources }), /en cours/);
    await release();
    await purge({ dest: sb.usb, policy: { mode: 'smart' }, getFree: async () => 1e12 }); // ne lève plus
  } finally {
    await sb.cleanup();
  }
});

test('verrou périmé (processus mort) : repris automatiquement', async () => {
  const sb = await sandbox();
  try {
    await fsp.mkdir(path.join(sb.usb, 'Backin-Time'), { recursive: true });
    await fsp.writeFile(path.join(sb.usb, 'Backin-Time', 'lock'), JSON.stringify({ pid: 2147483646, host: os.hostname(), kind: 'backup', time: Date.now() }));
    await fsp.writeFile(path.join(sb.src, 'a.txt'), 'A');
    const r = await runBackup({ dest: sb.usb, sources: sb.sources });
    assert.equal(r.changed, true);
  } finally {
    await sb.cleanup();
  }
});
