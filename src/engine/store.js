'use strict';
/**
 * Dépôt de sauvegarde sur le support (clé USB).
 *
 *   <dest>/Backin-Time/
 *     objects/ab/abcdef…        contenu des fichiers, nommé par son SHA-256
 *     snapshots/<id>.json.gz    manifeste complet d'un instantané
 *     snapshots/<id>.meta.json  résumé léger (liste rapide)
 *     tmp/                      écritures en cours
 *
 * Aucune dépendance au système de fichiers (pas de hard links) : fonctionne
 * sur FAT32, exFAT et NTFS.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const os = require('os');
const { execFile } = require('child_process');
const { promisify } = require('util');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const ROOT_DIR = 'Backin-Time';
const { LEGACY_DIR } = require('./legacy');
const USERS_DIR = 'utilisateurs';
const prepared = new Set(); // « lecteur|série » déjà préparés pour l'utilisateur courant
const FORMAT = 1;

const SMALL_FILE = 1024 * 1024; // en dessous : lecture directe, sans flux
const GONE_MSG = 'Le support de sauvegarde a été retiré pendant l\'opération. Rebranchez-le : la sauvegarde reprendra automatiquement.';
const heldLocks = new Set(); // supports verrouillés par ce processus

function goneError() {
  const e = new Error(GONE_MSG);
  e.code = 'SUPPORT_RETIRE';
  return e;
}

class Store {
  constructor(dest) {
    this.dest = dest;
    this.base = Store.user ? path.join(dest, ROOT_DIR, USERS_DIR, Store.user) : path.join(dest, ROOT_DIR);
    this.objectsDir = path.join(this.base, 'objects');
    this.snapsDir = path.join(this.base, 'snapshots');
    this.tmpDir = path.join(this.base, 'tmp');
    this._cache = new Map();
    this._dirs = new Set(); // dossiers d'objets déjà créés (évite un mkdir par fichier)
    this._claimed = new Set(); // objets en cours d'écriture par cette instance
  }

  async init() {
    await fsp.mkdir(this.objectsDir, { recursive: true });
    await fsp.mkdir(this.snapsDir, { recursive: true });
    await fsp.mkdir(this.tmpDir, { recursive: true });
    const metaFile = path.join(this.base, 'store.json');
    try {
      const m = JSON.parse(await fsp.readFile(metaFile, 'utf8'));
      if (m.format > FORMAT) throw new Error('Sauvegarde créée par une version plus récente de Backin-Time.');
    } catch (e) {
      if (e.code !== 'ENOENT') {
        if (e instanceof SyntaxError) {
          /* fichier illisible : on le réécrit */
        } else throw e;
      }
      await fsp.writeFile(metaFile, JSON.stringify({ format: FORMAT, createdAt: Date.now(), id: crypto.randomUUID(), owner: { user: Store.user || '', host: os.hostname() } }));
    }
    // nettoyage des restes d'une sauvegarde interrompue
    for (const f of await fsp.readdir(this.tmpDir).catch(() => [])) {
      await fsp.rm(path.join(this.tmpDir, f), { force: true }).catch(() => {});
    }
  }


  /**
   * Verrou exclusif sur le support : une seule opération d'écriture
   * (sauvegarde ou purge) à la fois. Un verrou laissé par un processus mort
   * de cette machine, ou vieux de plus de 12 h, est repris.
   * @returns {Promise<() => Promise<void>>} fonction de libération
   */
  async acquireLock(kind) {
    if (Store.user) await Store.prepareUser(this.dest); // migration éventuelle avant toute écriture
    await fsp.mkdir(this.base, { recursive: true });
    const file = path.join(this.base, 'lock');
    const body = JSON.stringify({ pid: process.pid, host: os.hostname(), kind, time: Date.now() });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await fsp.writeFile(file, body, { flag: 'wx' });
        heldLocks.add(file);
        return async () => {
          heldLocks.delete(file);
          await fsp.rm(file, { force: true }).catch(() => {});
        };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        let stale = false;
        try {
          const cur = JSON.parse(await fsp.readFile(file, 'utf8'));
          if (Date.now() - cur.time > 12 * 3600e3) stale = true;
          // Verrou à notre nom mais que nous ne tenons plus : reste d'un retrait brutal de la clé.
          else if (cur.pid === process.pid && cur.host === os.hostname() && !heldLocks.has(file)) stale = true;
          else if (cur.host === os.hostname()) {
            try {
              process.kill(cur.pid, 0);
            } catch (err) {
              if (err.code === 'ESRCH') stale = true;
            }
          }
        } catch {
          stale = true; // verrou illisible
        }
        if (!stale) break;
        await fsp.rm(file, { force: true }).catch(() => {});
      }
    }
    throw new Error('Une autre opération Backin-Time est en cours sur ce support.');
  }

  /**
   * État du support : 'ok' (accessible), 'absent' (lettre inexistante), 'locked' (lettre présente mais
   * illisible : typiquement un volume BitLocker verrouillé) ou 'other' (une autre clé a repris la lettre :
   * le numéro de série du volume `expectDev` ne correspond pas).
   */
  async probe(expectDev, expectId) {
    try {
      const st = await fsp.stat(this.dest, { bigint: true });
      // Empreinte : le dossier de sauvegarde de ce disque doit porter l'identifiant mémorisé par l'application.
      // Elle fait foi : si elle correspond, le disque est le bon même si son numéro de série a changé (reformatage, clonage).
      const id = expectId ? await Store.readId(this.dest) : '';
      if (expectId && id && id !== expectId) return 'other';
      const sameId = !!(expectId && id && id === expectId);
      if (expectDev && !sameId && String(st.dev) !== String(expectDev)) return 'other';
      if (Store.user) {
        const key = this.dest + '|' + st.dev;
        if (!prepared.has(key)) {
          try { await Store.prepareUser(this.dest); prepared.add(key); } catch { /* réessayé au prochain passage */ }
        }
      }
      return 'ok';
    } catch (e) {
      return e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? 'absent' : 'locked';
    }
  }

  /**
   * Séparation des utilisateurs Windows : chacun a son dossier `Backin-Time/utilisateurs/<nom>`.
   * Une sauvegarde faite avant cette séparation (dossiers à plat) est rattachée au premier utilisateur
   * qui ouvre le support, puis le dossier est protégé par des droits NTFS quand le volume les gère.
   */
  /** Fichier d'identité du dossier de sauvegarde de l'utilisateur courant sur ce support. */
  static idFile(dest) {
    return path.join(dest, ROOT_DIR, ...(Store.user ? [USERS_DIR, Store.user] : []), 'store.json');
  }

  /** Empreinte du dossier de sauvegarde ('' si le dossier n'existe pas encore). */
  static async readId(dest) {
    const tryRead = async (f) => { try { return String(JSON.parse(await fsp.readFile(f, 'utf8')).id || ''); } catch { return ''; } };
    return (await tryRead(Store.idFile(dest))) || (await tryRead(Store.idFile(dest).replace(path.sep + ROOT_DIR + path.sep, path.sep + LEGACY_DIR + path.sep)));
  }

  /** Dossier d'une version antérieure de l'application : renommé une fois pour toutes (sans copie : même volume). */
  static async migrateRoot(dest) {
    const oldDir = path.join(dest, LEGACY_DIR);
    const newDir = path.join(dest, ROOT_DIR);
    if (fs.existsSync(oldDir) && !fs.existsSync(newDir)) await fsp.rename(oldDir, newDir);
  }

  /** Lit l'empreinte, en la créant pour une sauvegarde plus ancienne qui n'en a pas ('' si aucun dossier). */
  static async ensureId(dest) {
    const f = Store.idFile(dest);
    let m;
    try { m = JSON.parse(await fsp.readFile(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return ''; m = {}; }
    if (!m.owner) { m.owner = { user: Store.user || '', host: os.hostname() }; m._stamp = true; }
    if (!m.id || m._stamp) {
      delete m._stamp;
      if (!m.id) m.id = crypto.randomUUID();
      await fsp.writeFile(f + '.tmp', JSON.stringify({ format: FORMAT, createdAt: Date.now(), ...m }));
      await fsp.rename(f + '.tmp', f);
    }
    return String(m.id);
  }

  /** Chemin réseau (UNC, ou désigné comme tel par l'application) : pas de droits NTFS ni de migration à y faire. */
  static isNet(dest) {
    const d = String(dest || '');
    return d.startsWith('\\\\') || d.startsWith('//') || Store.netDests.has(path.resolve(d).toLowerCase());
  }

  static async prepareUser(dest) {
    if (Store.isNet(dest)) {
      await fsp.mkdir(path.join(dest, ROOT_DIR, USERS_DIR, Store.user), { recursive: true });
      return;
    }
    await Store.migrateRoot(dest);
    const root = path.join(dest, ROOT_DIR);
    const mine = path.join(root, USERS_DIR, Store.user);
    await fsp.mkdir(mine, { recursive: true });
    const legacy = ['objects', 'snapshots'].some((n) => fs.existsSync(path.join(root, n)));
    if (legacy) {
      for (const n of ['objects', 'snapshots', 'tmp', 'store.json']) {
        const from = path.join(root, n);
        if (fs.existsSync(from) && !fs.existsSync(path.join(mine, n))) await fsp.rename(from, path.join(mine, n));
      }
      await fsp.rm(path.join(root, 'lock'), { force: true }).catch(() => {});
    }
    await Store.lockDown(mine);
    await Store.ensureId(dest);
  }

  /** Droits NTFS : seul l'utilisateur et le système accèdent au dossier (sans effet sur exFAT/FAT32). */
  static async lockDown(dir) {
    if (process.platform !== 'win32') return;
    const marker = path.join(dir, 'acl.json');
    if (fs.existsSync(marker)) return;
    const who = process.env.USERNAME;
    if (!who) return;
    const ok = await new Promise((resolve) => {
      execFile('icacls.exe', [dir, '/inheritance:r', '/grant:r', `${process.env.USERDOMAIN ? process.env.USERDOMAIN + '\\' : ''}${who}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '/C', '/Q'], { windowsHide: true, timeout: 120000 }, (err) => resolve(!err));
    });
    await fsp.writeFile(marker, JSON.stringify({ ntfs: ok, time: Date.now() })).catch(() => {});
  }

  /** Le support est-il présent et lisible ? */
  async isOnline(expectDev, expectId) {
    return (await this.probe(expectDev, expectId)) === 'ok';
  }

  objectPath(hash) {
    return path.join(this.objectsDir, hash.slice(0, 2), hash);
  }

  /** L'objet existe-t-il (et, si `size` est donné, a-t-il la bonne taille : un objet tronqué par un retrait brutal est refusé) ? */
  async hasObject(hash, size) {
    try {
      const st = await fsp.stat(this.objectPath(hash));
      return size === undefined || st.size === size;
    } catch {
      return false;
    }
  }

  /**
   * Copie un fichier source dans le dépôt en une seule lecture (hash + copie).
   * @returns {{hash:string,size:number,mtimeMs:number,isNew:boolean}}
   */
  async putFile(srcPath) {
    const st0 = await fsp.stat(srcPath);
    const tmp = path.join(this.tmpDir, crypto.randomUUID());
    let size = 0;
    let h;
    try {
      if (st0.size <= SMALL_FILE) {
        // Petit fichier : lecture et écriture directes (bien moins coûteux qu'un flux).
        const buf = await fsp.readFile(srcPath);
        size = buf.length;
        h = crypto.createHash('sha256').update(buf).digest('hex');
        await fsp.writeFile(tmp, buf);
      } else {
        const hash = crypto.createHash('sha256');
        const tap = new Transform({
          transform(chunk, _enc, cb) {
            hash.update(chunk);
            size += chunk.length;
            cb(null, chunk);
          },
        });
        await pipeline(fs.createReadStream(srcPath), tap, fs.createWriteStream(tmp));
        h = hash.digest('hex');
      }
    } catch (e) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    const final = this.objectPath(h);
    let isNew = false;
    // Réservation synchrone : deux fichiers identiques traités en parallèle
    // n'écrivent (et ne comptent) l'objet qu'une seule fois.
    if (this._claimed.has(h)) {
      await fsp.rm(tmp, { force: true });
    } else {
      this._claimed.add(h);
      try {
        if (await this.hasObject(h, size)) {
          await fsp.rm(tmp, { force: true });
        } else {
          const dir = path.dirname(final);
          if (!this._dirs.has(dir)) {
            await fsp.mkdir(dir, { recursive: true });
            this._dirs.add(dir);
          }
          if (await fsp.access(final).then(() => true, () => false)) await fsp.rm(final, { force: true }).catch(() => {}); // objet existant mais tronqué
          try {
            await fsp.rename(tmp, final);
            isNew = true;
          } catch (e) {
            // Windows refuse de renommer sur un fichier existant : si l'objet
            // est apparu entre-temps, c'est bon.
            if (await this.hasObject(h, size)) await fsp.rm(tmp, { force: true });
            else throw e;
          }
        }
      } catch (e) {
        this._claimed.delete(h);
        await fsp.rm(tmp, { force: true }).catch(() => {});
        throw e;
      }
    }
    return { hash: h, size, mtimeMs: st0.mtimeMs, isNew };
  }

  async writeSnapshot(manifest, meta) {
    const id = manifest.id;
    const gz = await gzip(Buffer.from(JSON.stringify(manifest)));
    const tmp = path.join(this.tmpDir, 'snap-' + id);
    await fsp.writeFile(tmp, gz);
    await fsp.rename(tmp, path.join(this.snapsDir, id + '.json.gz'));
    const mtmp = path.join(this.tmpDir, 'meta-' + id);
    await fsp.writeFile(mtmp, JSON.stringify(meta));
    await fsp.rename(mtmp, path.join(this.snapsDir, id + '.meta.json'));
    this._cache.set(id, manifest);
  }

  /** Instantanés du plus récent au plus ancien. */
  async listSnapshots() {
    let files;
    try {
      files = await fsp.readdir(this.snapsDir);
    } catch {
      return [];
    }
    const metas = [];
    for (const f of files) {
      if (!f.endsWith('.meta.json')) continue;
      try {
        const meta = JSON.parse(await fsp.readFile(path.join(this.snapsDir, f), 'utf8'));
        await fsp.access(path.join(this.snapsDir, meta.id + '.json.gz')); // sans manifest, inutilisable
        metas.push(meta);
      } catch {
        /* meta corrompue : ignorée */
      }
    }
    return metas.sort((a, b) => b.time - a.time);
  }

  async loadManifest(id) {
    if (this._cache.has(id)) {
      const m = this._cache.get(id);
      this._cache.delete(id);
      this._cache.set(id, m);
      return m;
    }
    if (!/^[\w.-]+$/.test(id)) throw new Error('Identifiant d\'instantané invalide');
    const raw = await fsp.readFile(path.join(this.snapsDir, id + '.json.gz'));
    const m = JSON.parse((await gunzip(raw)).toString('utf8'));
    this._cache.set(id, m);
    while (this._cache.size > 3) this._cache.delete(this._cache.keys().next().value);
    return m;
  }
}

Store.netDests = new Set(); // destinations réseau (lecteur réseau monté ou chemin local désigné), en minuscules
Store.user = null; // nom de l'utilisateur Windows (défini par l'application) ; null = dossier à plat

module.exports = { Store, USERS_DIR, ROOT_DIR, FORMAT, goneError };
