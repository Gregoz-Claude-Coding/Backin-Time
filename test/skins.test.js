'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

// Faux hôte de traitement d'images : la taille est lue dans le contenu du fichier (« 2000x1200 … »).
global.__btHost = {
  call: async (method, a) => {
    assert.equal(method, 'image');
    let size = { width: 100, height: 100 };
    if (a.file) {
      let txt;
      try {
        txt = fs.readFileSync(a.file, 'utf8');
      } catch {
        throw new Error('illisible');
      }
      const m = /^(\d+)x(\d+)/.exec(txt);
      if (m) size = { width: +m[1], height: +m[2] };
    }
    return { ...size, b64: a.info ? undefined : Buffer.from('jpg').toString('base64') };
  },
};
const { Skins } = require('../src/main/skins');
const { Config } = require('../src/main/config');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-skin-'));
  const config = new Config(dir);
  return { dir, config, skins: new Skins(dir, config) };
}

test('décors fournis listés depuis le manifeste', () => {
  const { skins } = setup();
  const l = skins.list();
  assert.ok(l.skins.length >= 6);
  assert.ok(l.skins.some((s) => s.id === 'aurore'));
  assert.equal(l.current, 'aurore');
});

test('ajout, sélection et suppression d\'une image personnelle', async () => {
  const { dir, config, skins } = setup();
  const img = path.join(dir, 'Mon_paysage.png');
  fs.writeFileSync(img, '2000x1200 fake');
  const r = await skins.add(img);
  assert.match(r.id, /^custom-[a-z0-9]{6,20}$/);
  assert.equal(r.label, 'Mon paysage');
  assert.equal(config.get().skin, r.id);
  assert.ok(fs.existsSync(path.join(dir, 'backgrounds', r.id + '.jpg')));
  skins.remove(r.id);
  assert.equal(config.get().skin, 'aurore');
  assert.ok(!fs.existsSync(path.join(dir, 'backgrounds', r.id + '.jpg')));
});

test('refus : mauvais format, trop petite, identifiant forgé', async () => {
  const { dir, skins } = setup();
  const txt = path.join(dir, 'a.gif');
  fs.writeFileSync(txt, '2000x1200');
  await assert.rejects(() => skins.add(txt), /Format/);
  const small = path.join(dir, 's.png');
  fs.writeFileSync(small, '300x200');
  await assert.rejects(() => skins.add(small), /petite/);
  assert.throws(() => skins.image('../../etc/passwd'), /inconnu/);
  assert.throws(() => skins.image('custom-zzzzzzzz'), /inconnu/);
});

test('configuration : décor inexistant ramené à Aurore, assombrissement borné', () => {
  const { config } = setup();
  config.set({ skin: 'custom-abcdef12', skinDim: 500 });
  assert.equal(config.get().skin, 'aurore');
  assert.equal(config.get().skinDim, 70);
  config.set({ skin: 'lune' });
  assert.equal(config.get().skin, 'lune');
});
