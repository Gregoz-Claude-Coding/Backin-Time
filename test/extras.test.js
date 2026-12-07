'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { chromiumToHtml, stageExtras } = require('../src/main/extras');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('export HTML des favoris Chromium', () => {
  const html = chromiumToHtml({ roots: { bookmark_bar: { name: 'Barre', type: 'folder', children: [{ type: 'url', name: 'A & B', url: 'https://ex.fr/?a=1&b=2' }] } } });
  assert.match(html, /<H3>Barre<\/H3>/);
  assert.match(html, /HREF="https:\/\/ex\.fr\/\?a=1&amp;b=2">A &amp; B<\/A>/);
});

test('stageExtras ne plante pas et crée le dossier', async () => {
  const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ft-')), 'staging');
  await stageExtras(d);
  assert.ok(fs.existsSync(d));
});

const { parse, layout } = require('../src/main/recyclebin');
const { binOriginal } = require('../src/engine/restore');

test('corbeille : rangement par emplacement d\'origine et restauration', () => {
  assert.deepStrictEqual(parse('C:\\$Recycle.Bin\\S-1\\$R1.docx\tC:\\Users\\vous\\Desktop\tRapport\n'), [{ src: 'C:\\$Recycle.Bin\\S-1\\$R1.docx', from: 'C:\\Users\\vous\\Desktop', name: 'Rapport' }]);
  assert.strictEqual(layout('C:\\Users\\vous\\Desktop', 'Rapport', 'C:\\$Recycle.Bin\\S-1\\$R1.docx'), 'C/Users/vous/Desktop/Rapport.docx');
  assert.strictEqual(layout('C:\\Users\\vous\\Desktop', 'a.txt', 'x\\$R2.txt'), 'C/Users/vous/Desktop/a.txt');
  assert.strictEqual(layout('\\\\serveur\\partage', 'a.txt', 'x'), null);
  assert.strictEqual(binOriginal('C/Users/vous/Desktop/Rapport.docx'), 'C:\\Users\\vous\\Desktop\\Rapport.docx');
  assert.throws(() => binOriginal('C/../x'));
});

test('restauration automatique des favoris dans le profil, sans choisir de dossier', async () => {
  const { applyExtras, summary } = require('../src/main/extras-restore');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-ex-'));
  const tmp = path.join(root, 'tmp');
  const local = path.join(root, 'Local');
  fs.mkdirSync(path.join(tmp, 'Edge', 'Default'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'Edge', 'Default', 'Bookmarks'), '{"nouveau":1}');
  fs.mkdirSync(path.join(local, 'Microsoft', 'Edge', 'User Data', 'Default'), { recursive: true });
  fs.writeFileSync(path.join(local, 'Microsoft', 'Edge', 'User Data', 'Default', 'Bookmarks'), '{"ancien":1}');
  const old = { l: process.env.LOCALAPPDATA, a: process.env.APPDATA, u: process.env.USERPROFILE };
  Object.assign(process.env, { LOCALAPPDATA: local, APPDATA: path.join(root, 'Roaming'), USERPROFILE: path.join(root, 'User') });
  try {
    const r = await applyExtras(tmp);
    const dst = path.join(local, 'Microsoft', 'Edge', 'User Data', 'Default', 'Bookmarks');
    assert.strictEqual(fs.readFileSync(dst, 'utf8'), '{"nouveau":1}');
    assert.strictEqual(fs.readFileSync(dst + '.avant-restauration', 'utf8'), '{"ancien":1}'); // l'ancien fichier est gardé
    assert.deepStrictEqual(r.done, ['Edge (Default)']);
    assert.match(summary(r), /restauré : Edge \(Default\)/);
  } finally {
    process.env.LOCALAPPDATA = old.l; process.env.APPDATA = old.a; process.env.USERPROFILE = old.u;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
