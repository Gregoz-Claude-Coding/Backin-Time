'use strict';
// Service de fond de la coque Tauri : on joue le rôle de la coque (lignes JSON sur stdin/stdout)
// et on vérifie que main.js démarre sans Electron, répond aux commandes et pilote tray/fenêtre.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');

function startHost() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-sc-'));
  const paths = { home: dir, appData: path.join(dir, 'Roaming'), documents: path.join(dir, 'Documents'), desktop: path.join(dir, 'Desktop'), pictures: path.join(dir, 'Pictures') };
  for (const p of Object.values(paths)) fs.mkdirSync(p, { recursive: true });
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'sidecar', 'index.js')], {
    env: { ...process.env, BT_PATHS: JSON.stringify(paths), APPDATA: paths.appData },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const calls = [];
  const sent = [];
  const waiting = new Map();
  let id = 1;
  const send = (o) => child.stdin.writable && child.stdin.write(JSON.stringify(o) + '\n');
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line); // toute ligne non JSON sur stdout casserait le protocole
    if (m.t === 'call') {
      calls.push(m);
      const v = m.m === 'dialog.open' ? { canceled: true, filePaths: [] } : null;
      send({ t: 'res', id: m.id, ok: true, v });
    } else if (m.t === 'send') sent.push(m.msg);
    else if (m.t === 'res') {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      m.ok ? w.resolve(m.v) : w.reject(new Error(m.err));
    }
  });
  const req = (ch, arg) =>
    new Promise((resolve, reject) => {
      const i = id++;
      waiting.set(i, { resolve, reject });
      send({ t: 'req', id: i, ch, arg: arg === undefined ? null : arg });
    });
  const until = async (fn) => {
    for (let i = 0; i < 100; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('délai dépassé');
  };
  return { child, calls, sent, req, send, until, dir };
}

test('démarrage : fenêtre, icône de notification et menu demandés à la coque', async () => {
  const h = startHost();
  try {
    await h.until(() => h.calls.some((c) => c.m === 'window.create') && h.calls.some((c) => c.m === 'tray.create') && h.calls.some((c) => c.m === 'tray.setMenu'));
    const menu = h.calls.find((c) => c.m === 'tray.setMenu').a.items;
    assert.equal(menu.length, 4);
    assert.ok(menu[2].separator);
    assert.ok(h.calls.find((c) => c.m === 'tray.create').a.icon.endsWith('.png'));
  } finally {
    h.child.kill();
  }
});

test('commandes : état, dossier d\'origine, commande inconnue', async () => {
  const h = startHost();
  try {
    const st = await h.req('state:get');
    assert.ok(st && typeof st === 'object');
    assert.ok(st.version);
    await assert.rejects(h.req('nope:nope'), /inconnue/);
    const r = await h.req('dialog:pickFolder', { title: 'x' });
    assert.equal(r, null); // annulé
    assert.ok(h.calls.some((c) => c.m === 'dialog.open' && c.a.directory === true));
  } finally {
    h.child.kill();
  }
});

test('menu de l\'icône : « Quitter » demande l\'arrêt à la coque', async () => {
  const h = startHost();
  try {
    await h.until(() => h.calls.some((c) => c.m === 'tray.setMenu'));
    h.send({ t: 'evt', name: 'tray-menu', data: '3' });
    await h.until(() => h.calls.some((c) => c.m === 'app.quit'));
  } finally {
    h.child.kill();
  }
});

test('le service s\'arrête quand la coque disparaît', async () => {
  const h = startHost();
  await h.until(() => h.calls.length > 0);
  const closed = new Promise((r) => h.child.on('exit', r));
  h.child.stdin.end();
  await closed;
});
