'use strict';
// Allège l'application empaquetée : rendu logiciel Vulkan de Chromium (inutile ici : pas de WebGL).
// Les fichiers de licences (LICENSE, LICENSES.chromium.html) sont conservés.
const fs = require('fs');
const path = require('path');

exports.default = async function afterPack(ctx) {
  const dir = ctx.appOutDir;
  const rm = ['vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll'];
  let freed = 0;
  for (const f of rm) {
    const p = path.join(dir, f);
    try { freed += fs.statSync(p).size; fs.rmSync(p, { force: true }); } catch { /* absent */ }
  }
  console.log(`  • allègement : ${(freed / 1048576).toFixed(1)} Mo retirés de ${dir}`);
};
