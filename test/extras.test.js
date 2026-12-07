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
