'use strict';
/**
 * Service de fond Backin-Time pour la coque Tauri : exécute main.js (moteur, planificateur, réglages)
 * sans Electron. Dialogue avec la coque en lignes JSON sur stdin/stdout.
 *   coque → service : {t:'req',id,ch,arg} · {t:'res',id,ok,v|err} · {t:'evt',name,data}
 *   service → coque : {t:'res',id,ok,v|err} · {t:'call',id,m,a} · {t:'send',msg}
 */
const Module = require('module');
const readline = require('readline');
const { EventEmitter } = require('events');

// stdout est réservé au protocole : tout le reste part sur stderr (journal de la coque).
const out = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);
const write = (o) => out(JSON.stringify(o) + '\n');

const events = new EventEmitter();
const pending = new Map();
let nextId = 1;
global.__btHost = {
  call(m, a) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      write({ t: 'call', id, m, a });
    });
  },
  send: (msg) => write({ t: 'send', msg }),
};

const shim = require('./electron-shim');
shim.wire(events);
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === 'electron' ? shim : origLoad.call(this, request, ...rest);
};

process.on('uncaughtException', (e) => console.error('uncaughtException', e && e.stack ? e.stack : e));
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e && e.stack ? e.stack : e));

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.t === 'req') {
    const fn = shim.ipcHandlers.get(m.ch);
    try {
      if (!fn) throw new Error('Commande inconnue : ' + m.ch);
      const v = await fn({}, m.arg === null ? undefined : m.arg);
      write({ t: 'res', id: m.id, ok: true, v: v === undefined ? null : v });
    } catch (e) {
      write({ t: 'res', id: m.id, ok: false, err: String((e && e.message) || e) });
    }
  } else if (m.t === 'res') {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.v);
    else p.reject(new Error(m.err || 'Erreur'));
  } else if (m.t === 'evt') {
    events.emit(m.name, m.data);
  }
});
// La coque a disparu : on s'arrête avec elle.
rl.on('close', () => process.exit(0));

require('../main/main.js');
