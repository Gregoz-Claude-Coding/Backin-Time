'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { runBackup, Store, SnapshotView, listLive, annotateMissing, preflight, restore, safeJoin } = require('../src/engine');

async function sandbox() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ft-'));
  const desk = path.join(root, 'Bureau');
  const docs = path.join(root, 'Documents');
  const usb = path.join(root, 'USB');
  await fsp.mkdir(desk, { recursive: true });
  await fsp.mkdir(docs, { recursive: true });
  await fsp.mkdir(usb, { recursive: true });
  const sources = [
    { id: 'desktop', label: 'Bureau', path: desk },
    { id: 'documents', label: 'Documents', path: docs },
  ];
  return { root, desk, docs, usb, sources, cleanup: () => fsp.rm(root, { recursive: true, force: true }) };
}
let clock = Date.UTC(2026, 11, 1, 12, 0, 0);
const tick = () => (clock += 60_000);
const bk = (sb, extra = {}) => runBackup({ dest: sb.usb, sources: sb.sources, now: tick, ...extra });

test('premier instantané : copie tout, ne recopie rien au second passage', async () => {
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.desk, 'a.txt'), 'hello');
    await fsp.mkdir(path.join(sb.docs, 'sub'));
    await fsp.writeFile(path.join(sb.docs, 'sub', 'b.txt'), 'world');
    const r1 = await bk(sb);
    assert.equal(r1.changed, true);
    assert.equal(r1.added, 2);
    const r2 = await bk(sb);
    assert.equal(r2.changed, false, 'rien n\'a changé : pas de nouvel instantané');
    const snaps = await new Store(sb.usb).listSnapshots();
    assert.equal(snaps.length, 1);
  } finally {
    await sb.cleanup();
  }
});

test('déduplication : deux fichiers identiques = un seul objet', async () => {
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.desk, 'x.txt'), 'same');
    await fsp.writeFile(path.join(sb.docs, 'y.txt'), 'same');
    const r = await bk(sb);
    assert.equal(r.bytes, 4);
  } finally {
    await sb.cleanup();
  }
});

test('suppression et déplacement conservés dans les anciens instantanés', async () => {
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.desk, 'facture.pdf'), 'PDF-1');
    await fsp.writeFile(path.join(sb.desk, 'photo.jpg'), 'JPG-1');
    await bk(sb);
    await fsp.rm(path.join(sb.desk, 'facture.pdf'));
    await fsp.mkdir(path.join(sb.docs, 'Archive'));
    await fsp.rename(path.join(sb.desk, 'photo.jpg'), path.join(sb.docs, 'Archive', 'photo.jpg'));
    const r = await bk(sb);
    assert.equal(r.changed, true);
    assert.equal(r.deleted, 2); // facture supprimée + photo disparue du Bureau
    assert.equal(r.added, 1); // photo apparue dans Documents/Archive

    const store = new Store(sb.usb);
    const [recent, old] = await store.listSnapshots();
    const vOld = new SnapshotView(await store.loadManifest(old.id));
    const vNew = new SnapshotView(await store.loadManifest(recent.id));
    assert.deepEqual(vOld.listDir('desktop').map((e) => e.name).sort(), ['facture.pdf', 'photo.jpg']);
    assert.deepEqual(vNew.listDir('desktop').map((e) => e.name), []);
    assert.deepEqual(vNew.listDir('documents', 'Archive').map((e) => e.name), ['photo.jpg']);

    const live = await listLive(sb.sources[0], '');
    assert.deepEqual(live, []);
    const annotated = await annotateMissing(vOld.listDir('desktop'), sb.sources[0]);
    assert.ok(annotated.every((e) => e.missingNow));
  } finally {
    await sb.cleanup();
  }
});

test('modification : l\'ancienne version reste récupérable', async () => {
  const sb = await sandbox();
  try {
    const f = path.join(sb.docs, 'rapport.txt');
    await fsp.writeFile(f, 'version 1');
    await bk(sb);
    await new Promise((r) => setTimeout(r, 15));
    await fsp.writeFile(f, 'version 2 plus longue');
    const r = await bk(sb);
    assert.equal(r.modified, 1);
    const store = new Store(sb.usb);
    const [, old] = await store.listSnapshots();
    const res = await restore({
      dest: sb.usb,
      snapshotId: old.id,
      items: [{ root: 'documents', rel: 'rapport.txt' }],
      target: { mode: 'original' },
      conflict: 'replace',
    });
    assert.equal(res.replaced, 1);
    assert.equal(await fsp.readFile(f, 'utf8'), 'version 1');
  } finally {
    await sb.cleanup();
  }
});

test('restauration d\'un fichier supprimé et d\'un dossier entier', async () => {
  const sb = await sandbox();
  try {
    await fsp.mkdir(path.join(sb.desk, 'Vacances', 'Corse'), { recursive: true });
    await fsp.writeFile(path.join(sb.desk, 'Vacances', 'Corse', 'plage.jpg'), 'IMG');
    await fsp.writeFile(path.join(sb.desk, 'Vacances', 'notes.txt'), 'NOTES');
    await fsp.writeFile(path.join(sb.desk, 'solo.txt'), 'SOLO');
    await bk(sb);
    await fsp.rm(path.join(sb.desk, 'Vacances'), { recursive: true });
    await fsp.rm(path.join(sb.desk, 'solo.txt'));
    await fsp.writeFile(path.join(sb.desk, 'autre.txt'), 'x');
    await bk(sb);

    const store = new Store(sb.usb);
    const [, old] = await store.listSnapshots();
    const items = [
      { root: 'desktop', rel: 'Vacances' },
      { root: 'desktop', rel: 'solo.txt' },
    ];
    const pf = await preflight({ dest: sb.usb, snapshotId: old.id, items, target: { mode: 'original' } });
    assert.equal(pf.files, 3);
    assert.equal(pf.conflicts, 0);
    const res = await restore({ dest: sb.usb, snapshotId: old.id, items, target: { mode: 'original' } });
    assert.equal(res.restored, 3);
    assert.equal(await fsp.readFile(path.join(sb.desk, 'Vacances', 'Corse', 'plage.jpg'), 'utf8'), 'IMG');
    assert.equal(await fsp.readFile(path.join(sb.desk, 'solo.txt'), 'utf8'), 'SOLO');
  } finally {
    await sb.cleanup();
  }
});

test('conflit : « garder les deux » ne détruit rien', async () => {
  const sb = await sandbox();
  try {
    const f = path.join(sb.desk, 'a.txt');
    await fsp.writeFile(f, 'ancien');
    await bk(sb);
    await new Promise((r) => setTimeout(r, 15));
    await fsp.writeFile(f, 'nouveau contenu');
    await bk(sb);
    const store = new Store(sb.usb);
    const [, old] = await store.listSnapshots();
    const items = [{ root: 'desktop', rel: 'a.txt' }];
    const pf = await preflight({ dest: sb.usb, snapshotId: old.id, items, target: { mode: 'original' } });
    assert.equal(pf.conflicts, 1);
    const fixed = () => new Date('2026-12-07T10:00:00Z');
    const r1 = await restore({ dest: sb.usb, snapshotId: old.id, items, target: { mode: 'original' }, conflict: 'keep-both', now: fixed });
    const r2 = await restore({ dest: sb.usb, snapshotId: old.id, items, target: { mode: 'original' }, conflict: 'keep-both', now: fixed });
    assert.equal(r1.kept, 1);
    assert.equal(r2.kept, 1);
    assert.equal(await fsp.readFile(f, 'utf8'), 'nouveau contenu');
    assert.equal(await fsp.readFile(path.join(sb.desk, 'a (restauré 2026-12-07).txt'), 'utf8'), 'ancien');
    assert.equal(await fsp.readFile(path.join(sb.desk, 'a (restauré 2026-12-07 2).txt'), 'utf8'), 'ancien');
  } finally {
    await sb.cleanup();
  }
});

test('restauration vers un autre dossier', async () => {
  const sb = await sandbox();
  try {
    await fsp.mkdir(path.join(sb.docs, 'Pro'));
    await fsp.writeFile(path.join(sb.docs, 'Pro', 'contrat.pdf'), 'C');
    await bk(sb);
    const [snap] = await new Store(sb.usb).listSnapshots();
    const out = path.join(sb.root, 'Sortie');
    await restore({ dest: sb.usb, snapshotId: snap.id, items: [{ root: 'documents', rel: 'Pro' }], target: { mode: 'dir', targetDir: out } });
    assert.equal(await fsp.readFile(path.join(out, 'Pro', 'contrat.pdf'), 'utf8'), 'C');
  } finally {
    await sb.cleanup();
  }
});

test('source introuvable (disque absent) : pas de fausse suppression de masse', async () => {
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.desk, 'a.txt'), 'A');
    await fsp.writeFile(path.join(sb.docs, 'b.txt'), 'B');
    await bk(sb);
    await fsp.rm(sb.docs, { recursive: true });
    await fsp.writeFile(path.join(sb.desk, 'c.txt'), 'C');
    const r = await bk(sb);
    assert.equal(r.deleted, 0);
    assert.ok(r.errors.some((e) => e.error === 'SOURCE_INTROUVABLE'));
    const store = new Store(sb.usb);
    const [recent] = await store.listSnapshots();
    const v = new SnapshotView(await store.loadManifest(recent.id));
    assert.deepEqual(v.listDir('documents').map((e) => e.name), ['b.txt']);
  } finally {
    await sb.cleanup();
  }
});

test('exclusions et lecture seule du support', async () => {
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.desk, 'Thumbs.db'), 'x');
    await fsp.writeFile(path.join(sb.desk, '~$brouillon.docx'), 'x');
    await fsp.writeFile(path.join(sb.desk, 'vrai.docx'), 'ok');
    const r = await bk(sb);
    assert.equal(r.added, 1);
  } finally {
    await sb.cleanup();
  }
});

test('sécurité : aucun chemin ne peut sortir de sa racine', async () => {
  assert.throws(() => safeJoin('/tmp/x', '../etc/passwd'));
  assert.throws(() => safeJoin('/tmp/x', 'a/../../b'));
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.desk, 'a.txt'), 'A');
    await bk(sb);
    const [snap] = await new Store(sb.usb).listSnapshots();
    await assert.rejects(restore({ dest: sb.usb, snapshotId: snap.id, items: [{ root: 'desktop', rel: '../a.txt' }], target: { mode: 'original' } }));
    await assert.rejects(new Store(sb.usb).loadManifest('../../etc/passwd'));
  } finally {
    await sb.cleanup();
  }
});

test('fichiers ouverts dans Office ou en cours d\'écriture : ignorés, version précédente conservée', async () => {
  const { openedByOffice } = require('../src/engine/backup');
  assert.equal(openedByOffice('Rapport.docx', new Set(['Rapport.docx', '~$pport.docx'])), true);
  assert.equal(openedByOffice('a.xlsx', new Set(['a.xlsx', '~$a.xlsx'])), true);
  assert.equal(openedByOffice('Rapport.docx', new Set(['Rapport.docx', '~$autre.docx'])), false);
  assert.equal(openedByOffice('x.odt', new Set(['x.odt', '.~lock.x.odt#'])), true);
  const sb = await sandbox();
  try {
    const f = path.join(sb.docs, 'Rapport.docx');
    await fsp.writeFile(f, 'v1');
    await bk(sb);
    await fsp.writeFile(f, 'v2 en cours d\'édition');
    await fsp.writeFile(path.join(sb.docs, '~$pport.docx'), 'lock');
    await fsp.writeFile(path.join(sb.docs, 'autre.txt'), 'neuf');
    const r = await bk(sb);
    assert.equal(r.skipped, 1);
    assert.ok(r.errors.some((e) => e.error === 'FICHIER_OUVERT'));
    const store = new Store(sb.usb);
    const view = new SnapshotView(await store.loadManifest((await store.listSnapshots())[0].id));
    const names = view.listDir('documents', '').map((e) => e.name);
    assert.ok(names.includes('Rapport.docx') && names.includes('autre.txt'));
    assert.ok(!names.includes('~$pport.docx'));
    // Une fois fermé (verrou supprimé), la nouvelle version est sauvegardée.
    await fsp.rm(path.join(sb.docs, '~$pport.docx'));
    const r2 = await bk(sb);
    assert.equal(r2.modified, 1);
    assert.equal(r2.skipped, 0);
  } finally {
    await sb.cleanup();
  }
});

test('fichier modifié à l\'instant : reporté au passage suivant', async () => {
  const sb = await sandbox();
  try {
    const f = path.join(sb.desk, 'live.txt');
    await fsp.writeFile(f, 'x');
    const st = await fsp.stat(f);
    const r = await runBackup({ dest: sb.usb, sources: sb.sources, now: () => st.mtimeMs + 1000 });
    assert.equal(r.skipped, 1);
    assert.ok(r.errors.some((e) => e.error === 'FICHIER_EN_COURS'));
  } finally {
    await sb.cleanup();
  }
});

test('clé arrachée pendant la sauvegarde : arrêt net, aucun instantané, reprise propre au rebranchement', async () => {
  const sb = await sandbox();
  try {
    for (let i = 0; i < 120; i++) await fsp.writeFile(path.join(sb.docs, `f${i}.txt`), 'contenu ' + i);
    let pulled = false;
    await assert.rejects(
      bk(sb, {
        onProgress: (p) => {
          if (!pulled && p.phase === 'copy' && p.done >= 25) {
            pulled = true;
            fs.rmSync(sb.usb, { recursive: true, force: true }); // « débranchement »
          }
        },
      }),
      (e) => e.code === 'SUPPORT_RETIRE'
    );
    assert.ok(pulled);
    // Rebranchement : dossier recréé, avec un verrou orphelin à notre nom (laissé par le retrait brutal).
    await fsp.mkdir(path.join(sb.usb, 'Backin-Time'), { recursive: true });
    await fsp.writeFile(path.join(sb.usb, 'Backin-Time', 'lock'), JSON.stringify({ pid: process.pid, host: os.hostname(), kind: 'backup', time: Date.now() }));
    const r = await bk(sb);
    assert.equal(r.changed, true);
    assert.equal(r.added, 120);
    assert.equal((await new Store(sb.usb).listSnapshots()).length, 1);
  } finally {
    await sb.cleanup();
  }
});

test('objet tronqué (retrait brutal) : détecté et réécrit ; instantané sans manifest ignoré', async () => {
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.desk, 'a.txt'), 'contenu complet et entier');
    await bk(sb);
    const store = new Store(sb.usb);
    const snap = (await store.listSnapshots())[0];
    const h = (await store.loadManifest(snap.id)).entries['desktop/a.txt'].h;
    await fsp.writeFile(store.objectPath(h), 'conte'); // tronqué
    await fsp.writeFile(path.join(sb.desk, 'b.txt'), 'autre'); // force un nouvel instantané
    const r = await bk(sb);
    assert.equal(r.changed, true);
    assert.equal((await fsp.readFile(store.objectPath(h), 'utf8')), 'contenu complet et entier');
    // meta orpheline (manifest absent) : ignorée
    await fsp.writeFile(path.join(store.snapsDir, 'fantome.meta.json'), JSON.stringify({ id: 'fantome', time: 1 }));
    const ids = (await store.listSnapshots()).map((m) => m.id);
    assert.ok(!ids.includes('fantome'));
  } finally {
    await sb.cleanup();
  }
});

test('Store.probe : support présent, absent, autre volume', async () => {
  const sb = await sandbox();
  try {
    const st = new Store(sb.usb);
    assert.equal(await st.probe(), 'ok');
    assert.equal(await st.isOnline(), true);
    const dev = String((await fsp.stat(sb.usb, { bigint: true })).dev);
    assert.equal(await st.probe(dev), 'ok');
    assert.equal(await st.probe(dev + '1'), 'other');
    assert.equal(await new Store(path.join(sb.usb, 'inexistant')).probe(), 'absent');
  } finally {
    await sb.cleanup();
  }
});

test('utilisateurs : dossier par utilisateur, ancienne sauvegarde rattachée au premier venu, isolation', async () => {
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.desk, 'a.txt'), 'secret');
    await bk(sb); // ancienne disposition à plat
    assert.ok(fs.existsSync(path.join(sb.usb, 'Backin-Time', 'objects')));
    Store.user = 'alice';
    assert.equal(await new Store(sb.usb).probe(), 'ok'); // migration
    assert.ok(!fs.existsSync(path.join(sb.usb, 'Backin-Time', 'objects')));
    assert.equal((await new Store(sb.usb).listSnapshots()).length, 1);
    Store.user = 'bob';
    assert.equal(await new Store(sb.usb).probe(), 'ok');
    assert.equal((await new Store(sb.usb).listSnapshots()).length, 0); // bob ne voit rien d'alice
    const r = await bk(sb);
    assert.equal(r.added, 1);
    assert.ok(fs.existsSync(path.join(sb.usb, 'Backin-Time', 'utilisateurs', 'bob', 'objects')));
    assert.equal((await new Store(sb.usb).listSnapshots()).length, 1);
  } finally {
    Store.user = null;
    await sb.cleanup();
  }
});

test('empreinte du dossier de sauvegarde : un autre disque ou un clone n\'est pas pris pour le bon', async () => {
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.desk, 'a.txt'), 'x');
    await bk(sb);
    const id = await Store.ensureId(sb.usb);
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal(await Store.ensureId(sb.usb), id); // stable
    assert.equal(await new Store(sb.usb).probe(undefined, id), 'ok');
    assert.equal(await new Store(sb.usb).probe(undefined, 'autre-empreinte'), 'other');
    assert.equal(await Store.ensureId(path.join(sb.usb, 'inexistant')), ''); // pas de dossier : pas d'empreinte
  } finally {
    await sb.cleanup();
  }
});

test('ancien dossier de sauvegarde : renommé automatiquement, sauvegardes conservées', async () => {
  const sb = await sandbox();
  try {
    await fsp.writeFile(path.join(sb.desk, 'a.txt'), 'x');
    await bk(sb);
    const { LEGACY_DIR } = require('../src/engine/legacy');
    await fsp.rename(path.join(sb.usb, 'Backin-Time'), path.join(sb.usb, LEGACY_DIR)); // support créé par une ancienne version
    Store.user = 'alice';
    assert.equal(await new Store(sb.usb).probe(), 'ok');
    assert.ok(!fs.existsSync(path.join(sb.usb, LEGACY_DIR)));
    assert.equal((await new Store(sb.usb).listSnapshots()).length, 1);
  } finally {
    Store.user = null;
    await sb.cleanup();
  }
});
