'use strict';
/**
 * Récupération sur un autre PC (ou après un formatage) et code de réplication.
 *
 * Chaque dossier utilisateur du support (`Backin-Time/utilisateurs/<nom>`) porte un fichier `store.json` qui
 * mémorise son propriétaire (utilisateur + machine) et, si l'utilisateur en a défini un, l'empreinte (scrypt)
 * d'un code de réplication. Sans code, ouvrir ce dossier depuis un autre PC ou une autre session reste possible
 * (les droits NTFS du support font alors foi) ; avec un code, il est exigé hors de la machine et de la session d'origine.
 */
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { ROOT_DIR, USERS_DIR } = require('./store');

const userBase = (dest, user) => path.join(dest, ROOT_DIR, USERS_DIR, user);
const SAFE = /^[^\\/:*?"<>|]+$/;

function hashCode(code, salt) {
  return crypto.scryptSync(String(code), Buffer.from(salt, 'hex'), 32).toString('hex');
}

async function readJson(f) {
  try { return JSON.parse(await fsp.readFile(f, 'utf8')); } catch { return null; }
}

/** Utilisateurs présents sur un support (dossier de sauvegarde, lecteur réseau ou clé). */
async function listUsers(dest) {
  const root = path.join(dest, ROOT_DIR, USERS_DIR);
  let names = [];
  try { names = (await fsp.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name); } catch (e) {
    if (e.code === 'EACCES' || e.code === 'EPERM') { const err = new Error('Accès refusé au dossier de sauvegarde.'); err.code = 'DENIED'; throw err; }
  }
  const out = [];
  for (const user of names) {
    const base = userBase(dest, user);
    const meta = (await readJson(path.join(base, 'store.json'))) || {};
    let snaps = 0;
    let latest = 0;
    let denied = false;
    try {
      for (const f of await fsp.readdir(path.join(base, 'snapshots'))) {
        if (!f.endsWith('.meta.json')) continue;
        snaps++;
        const m = await readJson(path.join(base, 'snapshots', f));
        if (m && m.time > latest) latest = m.time;
      }
    } catch (e) { denied = e.code === 'EACCES' || e.code === 'EPERM'; }
    out.push({ user, id: String(meta.id || ''), protected: !!(meta.recovery && meta.recovery.hash), owner: meta.owner || null, snapshots: snaps, latest, denied });
  }
  return out.sort((a, b) => b.latest - a.latest);
}

/** Le code est-il exigé pour ouvrir ce dossier ici ? (autre machine ou autre session que celle d'origine) */
function needsCode(info, currentUser) {
  if (!info || !info.protected) return false;
  const o = info.owner || {};
  return o.host !== os.hostname() || o.user !== currentUser;
}

async function verifyCode(dest, user, code) {
  const meta = await readJson(path.join(userBase(dest, user), 'store.json'));
  const r = meta && meta.recovery;
  if (!r || !r.hash) return true;
  const a = Buffer.from(hashCode(code, r.salt), 'hex');
  const b = Buffer.from(r.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function writeMeta(dest, user, mutate) {
  const f = path.join(userBase(dest, user), 'store.json');
  const meta = (await readJson(f)) || {};
  mutate(meta);
  await fsp.writeFile(f + '.tmp', JSON.stringify(meta));
  await fsp.rename(f + '.tmp', f);
}

/** Définit, change ou retire (code vide) le code de réplication. Changer ou retirer exige l'ancien code. */
async function setCode(dest, user, { code = '', current = '' } = {}) {
  if (!SAFE.test(user)) throw new Error('Utilisateur invalide.');
  if (!(await verifyCode(dest, user, current))) { const e = new Error('Code actuel incorrect.'); e.code = 'BAD_CODE'; throw e; }
  const c = String(code);
  if (c && c.length < 6) { const e = new Error('Code trop court.'); e.code = 'SHORT_CODE'; throw e; }
  await writeMeta(dest, user, (m) => {
    if (!c) delete m.recovery;
    else { const salt = crypto.randomBytes(16).toString('hex'); m.recovery = { salt, hash: hashCode(c, salt), createdAt: Date.now() }; }
  });
  return { protected: !!c };
}

async function hasCode(dest, user) {
  const meta = await readJson(path.join(userBase(dest, user), 'store.json'));
  return !!(meta && meta.recovery && meta.recovery.hash);
}

/** Remplace le profil d'un autre utilisateur (C:\Users\ancien\…) par celui de la session courante. */
function remapProfile(p, currentProfile) {
  const m = /^([a-zA-Z]:[\\/]Users[\\/])([^\\/]+)([\\/].*)?$/i.exec(String(p || ''));
  const cur = /^([a-zA-Z]:[\\/]Users[\\/])([^\\/]+)/i.exec(String(currentProfile || ''));
  if (!m || !cur) return p;
  return cur[1] + cur[2] + (m[3] || '');
}

module.exports = { listUsers, needsCode, verifyCode, setCode, hasCode, remapProfile };
