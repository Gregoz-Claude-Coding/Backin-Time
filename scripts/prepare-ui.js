'use strict';
// Prépare la version Tauri : interface (dist-ui, embarquée dans l'exécutable) et service Node (src-tauri/resources/app).
// node.exe est copié séparément (voir le workflow « Build Windows (Tauri) »).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const J = (...p) => path.join(root, ...p);
const copy = (from, to, filter) => fs.cpSync(from, to, { recursive: true, filter });
const skip = (f) => !/\.(test\.js|map)$/.test(f);

for (const d of [J('dist-ui'), J('src-tauri', 'resources', 'app')]) fs.rmSync(d, { recursive: true, force: true });

// Interface : sans mock-api.js, avec le pont Tauri ; polices/images de décor à la racine (../../assets/… se résout à /assets/…).
copy(J('src', 'renderer'), J('dist-ui'), (f) => skip(f) && path.basename(f) !== 'mock-api.js');
copy(J('assets', 'skins'), J('dist-ui', 'assets', 'skins'));
const htmlPath = J('dist-ui', 'index.html');
let html = fs.readFileSync(htmlPath, 'utf8');
if (!html.includes('mock-api.js')) throw new Error('index.html : balise mock-api.js introuvable');
html = html.replace('<script src="mock-api.js"></script>', '<script src="tauri-bridge.js"></script>');
// Les appels vers la coque passent par le protocole ipc: / http://ipc.localhost.
html = html.replace("default-src 'self';", "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost;");
fs.writeFileSync(htmlPath, html);

// Service Node : moteur, planificateur, pont Electron, icônes et décors lus côté Node.
const app = J('src-tauri', 'resources', 'app');
for (const d of ['main', 'engine', 'sidecar']) copy(J('src', d), path.join(app, 'src', d), skip);
copy(J('assets', 'icons'), path.join(app, 'assets', 'icons'));
copy(J('assets', 'skins'), path.join(app, 'assets', 'skins'));
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'backin-time', version: require('../package.json').version }) + '\n');
fs.mkdirSync(J('src-tauri', 'resources', 'node'), { recursive: true });
console.log('Interface et service prêts.');
