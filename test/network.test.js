'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { runBackup, Store, replicate, clearStore, listUsers, needsCode, verifyCode, setCode, hasCode, remapProfile, SnapshotView, restore } = require('../src/engine');

let clock = Date.UTC(2027, 0, 1, 12, 0, 0);
const tick = () => (clock += 3_600_000);

async function rig() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'bt-net-'));
  const src = path.join(root, 'Docs');
  const net = path.join(root, 'partage');
  const spool = path.join(root, 'attente');
  const usb = path.join(root, 'usb');
  for (const d of [src, net, spool, usb]) await fsp.mkdir(d, { recursive: true });
  const sources = [{ id: 'documents', label: 'Documents', path: src }];
  return { root, src, net, spool, usb, sources, run: (dest, extra = {}) => runBackup({ dest, sources, now: tick, ...extra }), cleanup: () => fsp.rm(root, { recursive: true, force: true }) };
}
const objectCount = async (store) => {
  let n = 0;
  for (const d of await fsp.readdir(store.objectsDir).catch(() => [])) n += (await fsp.readdir(path.join(store.objectsDir, d))).length;
  return n;
};

test('réseau perdu : l’attente ne recopie que le nouveau, puis tout est renvoyé au partage', async () => {
  const r = await rig();
  Store.user = 'Alice';
  try {
    await fsp.writeFile(path.join(r.src, 'a.txt'), 'AAAA');
    await fsp.writeFile(path.join(r.src, 'b.txt'), 'BBBB');
    await r.run(r.net);
    const net = new Store(r.net);
    const [last] = await net.listSnapshots();
    const baseline = await net.loadManifest(last.id);
    // le réseau tombe : un fichier change, un autre apparaît
    await fsp.writeFile(path.join(r.src, 'b.txt'), 'BBBB-v2');
    await fsp.writeFile(path.join(r.src, 'c.txt'), 'CCCC');
    const res = await r.run(r.spool, { baseline });
    assert.equal(res.changed, true);
    const spool = new Store(r.spool);
    assert.equal(await objectCount(spool), 2, 'seuls b.txt (modifié) et c.txt (nouveau) sont dans l’attente');
    // le réseau revient
    const out = await replicate({ from: spool, to: net });
    assert.equal(out.snapshots, 1);
    assert.equal(out.dropped, 0);
    await clearStore(spool);
    assert.equal((await spool.listSnapshots()).length, 0);
    const snaps = await net.listSnapshots();
    assert.equal(snaps.length, 2);
    const man = await net.loadManifest(snaps[0].id);
    for (const e of Object.values(man.entries)) if (e.t === 'f') assert.ok(await net.hasObject(e.h, e.s), 'objet présent sur le partage');
    // restaurable depuis le partage
    const target = path.join(r.root, 'out');
    await restore({ dest: r.net, snapshotId: snaps[0].id, items: [{ root: 'documents', rel: 'c.txt' }], target: { mode: 'dir', targetDir: target }, conflict: 'replace' });
    assert.equal(await fsp.readFile(path.join(target, 'c.txt'), 'utf8'), 'CCCC');
  } finally { await r.cleanup(); }
});

test('sans changement par rapport à la base : rien n’est mis en attente', async () => {
  const r = await rig();
  Store.user = 'Alice';
  try {
    await fsp.writeFile(path.join(r.src, 'a.txt'), 'AAAA');
    await r.run(r.net);
    const net = new Store(r.net);
    const baseline = await net.loadManifest((await net.listSnapshots())[0].id);
    const res = await r.run(r.spool, { baseline });
    assert.equal(res.changed, false);
    assert.equal((await new Store(r.spool).listSnapshots()).length, 0);
  } finally { await r.cleanup(); }
});

test('clé ↔ réseau : seuls les instantanés plus récents sont copiés, dans les deux sens', async () => {
  const r = await rig();
  Store.user = 'Alice';
  try {
    await fsp.writeFile(path.join(r.src, 'a.txt'), '1');
    await r.run(r.usb);
    const usb = new Store(r.usb);
    const net = new Store(r.net);
    assert.equal((await replicate({ from: usb, to: net })).snapshots, 1);
    assert.equal((await replicate({ from: usb, to: net })).snapshots, 0, 'déjà à niveau');
    await fsp.writeFile(path.join(r.src, 'a.txt'), '2');
    await r.run(r.net); // clé absente : sauvegarde directe sur le réseau
    assert.equal((await replicate({ from: net, to: usb })).snapshots, 1, 'la clé rattrape le réseau');
    assert.equal((await usb.listSnapshots()).length, 2);
    // un ancien instantané purgé de la cible n’est pas recopié
    const oldest = (await usb.listSnapshots()).pop();
    await fsp.rm(path.join(r.usb, 'Backin-Time', 'utilisateurs', 'Alice', 'snapshots', oldest.id + '.meta.json'));
    await fsp.rm(path.join(r.usb, 'Backin-Time', 'utilisateurs', 'Alice', 'snapshots', oldest.id + '.json.gz'));
    assert.equal((await replicate({ from: net, to: usb })).snapshots, 0);
  } finally { await r.cleanup(); }
});

test('code de réplication : exigé hors de la machine ou de la session d’origine', async () => {
  const r = await rig();
  Store.user = 'Alice';
  try {
    await fsp.writeFile(path.join(r.src, 'a.txt'), 'x');
    await r.run(r.usb);
    await Store.ensureId(r.usb);
    let users = await listUsers(r.usb);
    assert.deepEqual(users.map((u) => u.user), ['Alice']);
    assert.equal(users[0].snapshots, 1);
    assert.equal(users[0].protected, false);
    assert.equal(needsCode(users[0], 'Bob'), false, 'sans code : ouverture libre');
    await assert.rejects(setCode(r.usb, 'Alice', { code: 'abc' }), /court/);
    await setCode(r.usb, 'Alice', { code: 'sésame-2027' });
    assert.equal(await hasCode(r.usb, 'Alice'), true);
    users = await listUsers(r.usb);
    assert.equal(users[0].protected, true);
    assert.equal(needsCode(users[0], 'Alice'), false, 'même machine, même session : pas de code');
    assert.equal(needsCode(users[0], 'Bob'), true, 'autre session : code exigé');
    assert.equal(await verifyCode(r.usb, 'Alice', 'mauvais'), false);
    assert.equal(await verifyCode(r.usb, 'Alice', 'sésame-2027'), true);
    await assert.rejects(setCode(r.usb, 'Alice', { code: '', current: 'mauvais' }), /incorrect/);
    await setCode(r.usb, 'Alice', { code: '', current: 'sésame-2027' });
    assert.equal(await hasCode(r.usb, 'Alice'), false);
  } finally { await r.cleanup(); }
});

test('autre PC : le profil de l’ancien utilisateur est remplacé par celui de la session', () => {
  assert.equal(remapProfile('C:\\Users\\Ancien\\Documents', 'C:\\Users\\Neuf'), 'C:\\Users\\Neuf\\Documents');
  assert.equal(remapProfile('D:\\Données', 'C:\\Users\\Neuf'), 'D:\\Données');
});

test('planificateur : réseau absent → mise en attente ; réseau revenu → envoi automatique', async () => {
  const { Scheduler } = require('../src/main/scheduler');
  const { Config } = require('../src/main/config');
  const r = await rig();
  Store.user = 'Alice';
  try {
    const old = (f) => fsp.utimes(path.join(r.src, f), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000)); // « fichier non récent »
    await fsp.writeFile(path.join(r.src, 'a.txt'), 'AAAA');
    await old('a.txt');
    const cfgDir = path.join(r.root, 'cfg');
    const config = new Config(cfgDir);
    const netDir = path.join(r.root, 'nas', 'sauv'); // n'existe pas encore : réseau perdu
    config.set({ netEnabled: true, netPath: netDir, destPath: '', sources: r.sources, autoBackup: true });
    assert.equal(config.isConfigured(), true);
    const done = [];
    const sch = new Scheduler({ config, spoolDir: path.join(r.root, 'attente2'), onDone: (x) => done.push(x), onProgress() {}, onState() {} });
    const res = await sch.backupNow();
    assert.equal(res.queued, true, 'sauvegarde mise en attente');
    assert.equal(await sch.countPending(), 1);
    await fsp.mkdir(netDir, { recursive: true }); // le réseau revient
    await fsp.writeFile(path.join(r.src, 'a.txt'), 'AAAA-2');
    await old('a.txt');
    const r2 = await sch.backupNow();
    assert.ok(!r2.queued, 'cette fois, directement sur le partage');
    assert.equal(await sch.countPending(), 0, 'l’attente a été envoyée et vidée');
    const snaps = await new Store(netDir).listSnapshots();
    assert.equal(snaps.length, 2, 'les deux sauvegardes sont sur le partage');
  } finally { await r.cleanup(); }
});
