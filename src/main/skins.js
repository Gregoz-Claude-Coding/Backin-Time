'use strict';
const fs = require('fs');
const path = require('path');
const imaging = require('./imaging');

const SKINS_DIR = path.join(__dirname, '..', '..', 'assets', 'skins');
const MAX_INPUT = 60 * 1024 * 1024; // 60 Mo
const MAX_CUSTOM = 12;
const EXT = new Set(['.jpg', '.jpeg', '.png', '.bmp']);
const CUSTOM_ID = /^custom-[a-z0-9]{6,20}$/;

/** Décors fournis avec l'application (liste dans assets/skins/skins.json : ajouter une image = ajouter une ligne). */
function builtins() {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(SKINS_DIR, 'skins.json'), 'utf8'));
    return list
      .filter((s) => /^[\w-]+$/.test(s.id) && /^[\w.-]+\.(jpg|jpeg|png)$/i.test(s.file) && fs.existsSync(path.join(SKINS_DIR, s.file)))
      .map((s) => ({ id: s.id, label: String(s.label || s.id), file: s.file, custom: false }));
  } catch {
    return [];
  }
}

class Skins {
  /** @param {string} userDir dossier de données de l'application */
  constructor(userDir, config) {
    this.dir = path.join(userDir, 'backgrounds');
    this.config = config;
  }

  customList() {
    return (this.config.get().customSkins || []).map((s) => ({ id: s.id, label: s.label, custom: true }));
  }

  list() {
    const c = this.config.get();
    return { skins: [...builtins(), ...this.customList()], current: c.skin, dim: c.skinDim };
  }

  _customFile(id) {
    if (!CUSTOM_ID.test(id) || !this.config.get().customSkins.some((s) => s.id === id)) throw new Error('Décor inconnu');
    return path.join(this.dir, id + '.jpg');
  }

  _file(id) {
    const b = builtins().find((s) => s.id === id);
    return b ? path.join(SKINS_DIR, b.file) : this._customFile(id);
  }

  /** Image plein format d'un décor personnalisé, en URL de données (la CSP interdit les fichiers locaux). */
  image(id) {
    const buf = fs.readFileSync(this._customFile(id));
    return 'data:image/jpeg;base64,' + buf.toString('base64');
  }

  /** Miniature d'un décor personnalisé (créée à l'import, relue depuis le disque : aucun décodage d'image lourde ici). */
  async thumb(id) {
    const file = this._customFile(id);
    const tfile = file.replace(/\.jpg$/, '.thumb.jpg');
    let buf;
    try {
      buf = fs.readFileSync(tfile);
    } catch {
      buf = await imaging.resize({ file, width: 320, format: 'jpeg', quality: 80 });
      if (!buf) return null;
      fs.writeFileSync(tfile, buf);
    }
    return 'data:image/jpeg;base64,' + buf.toString('base64');
  }

  /** Importe une image choisie par l'utilisateur : validée, réduite à 2560 px max, ré-encodée en JPEG. */
  async add(filePath) {
    const customs = this.config.get().customSkins || [];
    if (customs.length >= MAX_CUSTOM) throw new Error(`Limite de ${MAX_CUSTOM} images personnelles atteinte : supprimez-en une.`);
    const ext = path.extname(filePath).toLowerCase();
    if (!EXT.has(ext)) throw new Error('Format non pris en charge : utilisez une image JPG, PNG ou BMP.');
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size > MAX_INPUT) throw new Error('Image trop volumineuse (60 Mo maximum).');
    const size = await imaging.info({ file: filePath });
    if (!size) throw new Error('Image illisible.');
    const { width, height } = size;
    if (width < 800 || height < 450) throw new Error('Image trop petite (au moins 800 × 450 px).');
    const full = await imaging.resize({ file: filePath, width: Math.min(width, 2560), format: 'jpeg', quality: 90 });
    const small = full && (await imaging.resize({ buf: full, width: 320, format: 'jpeg', quality: 80 }));
    if (!full || !small) throw new Error('Image illisible.');
    const id = 'custom-' + Math.random().toString(36).slice(2, 10).padEnd(6, '0');
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(path.join(this.dir, id + '.jpg'), full);
    fs.writeFileSync(path.join(this.dir, id + '.thumb.jpg'), small);
    const label = path.basename(filePath, ext).replace(/[_-]+/g, ' ').slice(0, 24) || 'Mon image';
    this.config.set({ customSkins: [...customs, { id, label }], skin: id });
    return { id, label, custom: true };
  }

  remove(id) {
    const file = this._customFile(id);
    const c = this.config.get();
    const patch = { customSkins: c.customSkins.filter((s) => s.id !== id) };
    if (c.skin === id) patch.skin = 'aurore';
    this.config.set(patch);
    try {
      fs.rmSync(file, { force: true });
      fs.rmSync(file.replace(/\.jpg$/, '.thumb.jpg'), { force: true });
    } catch {
      /* déjà supprimé */
    }
  }
}

module.exports = { Skins, builtins };
