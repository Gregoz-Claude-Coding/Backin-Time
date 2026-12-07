'use strict';
const path = require('path');

/** Convertit un chemin relatif en clé POSIX ("a/b/c"). */
function toKey(...parts) {
  return parts
    .filter((p) => p !== undefined && p !== null && p !== '')
    .join('/')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\/|\/$/g, '');
}

/** Refuse tout chemin relatif qui sort de sa racine. */
function assertSafeRel(rel) {
  const segs = String(rel).replace(/\\/g, '/').split('/').filter(Boolean);
  if (segs.some((s) => s === '..' || s === '.')) {
    throw new Error('Chemin relatif invalide: ' + rel);
  }
  return segs;
}

/** Joint une racine disque et un chemin relatif POSIX, sans jamais en sortir. */
function safeJoin(rootDir, rel) {
  const segs = assertSafeRel(rel);
  const full = path.join(rootDir, ...segs);
  const base = path.resolve(rootDir);
  const res = path.resolve(full);
  if (res !== base && !res.startsWith(base + path.sep)) {
    throw new Error('Chemin hors de la racine: ' + rel);
  }
  return res;
}

/** Motifs d'exclusion : nom exact ou glob simple avec "*". */
function makeExcluder(patterns) {
  const res = (patterns || []).map((p) => {
    const esc = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp('^' + esc + '$', 'i');
  });
  return (name) => res.some((r) => r.test(name));
}

const DEFAULT_EXCLUDES = [
  'Thumbs.db',
  'desktop.ini',
  '.DS_Store',
  '~$*',
  '*.tmp',
  '$RECYCLE.BIN',
  'System Volume Information',
  'node_modules',
];

module.exports = { toKey, assertSafeRel, safeJoin, makeExcluder, DEFAULT_EXCLUDES };
