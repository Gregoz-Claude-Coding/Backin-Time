'use strict';
(() => {
  const api = window.api;
  const $ = (s, el = document) => el.querySelector(s);

  /** Petit constructeur DOM : tout texte passe par textContent (jamais innerHTML). */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v === null || v === undefined) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  // ---------- Mise en forme ----------
  const t = (fr, v) => I18N.t(fr, v);
  const tn = (n, one, many) => I18N.tn(n, one, many);
  let fDay, fHour, fShort, fShortY;
  function initFormats() {
    const L = I18N.locale;
    fDay = new Intl.DateTimeFormat(L, { weekday: 'long', day: 'numeric', month: 'long' });
    fHour = new Intl.DateTimeFormat(L, { hour: '2-digit', minute: '2-digit' });
    fShort = new Intl.DateTimeFormat(L, { day: 'numeric', month: 'short' });
    fShortY = new Intl.DateTimeFormat(L, { day: 'numeric', month: 'short', year: 'numeric' });
  }
  initFormats();
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const fullDate = (t) => cap(fDay.format(t)) + ' · ' + fHour.format(t);
  function tickLabel(ms) {
    const d = new Date(ms);
    const today = new Date();
    const mid = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((mid(today) - mid(d)) / 86400000);
    if (diff === 0) return t('Auj.') + ' ' + fHour.format(d);
    if (diff === 1) return t('Hier') + ' ' + fHour.format(d);
    if (d.getFullYear() === today.getFullYear()) return fShort.format(d) + ' ' + fHour.format(d);
    return fShortY.format(d);
  }
  function fmtSize(n) {
    const fr = I18N.lang === 'fr';
    if (n < 1024) return n + (fr ? ' o' : ' B');
    const u = fr ? ['Ko', 'Mo', 'Go', 'To'] : ['KB', 'MB', 'GB', 'TB'];
    let i = -1;
    do {
      n /= 1024;
      i++;
    } while (n >= 1024 && i < u.length - 1);
    return n.toLocaleString(I18N.locale, { minimumFractionDigits: 0, maximumFractionDigits: n < 10 ? 1 : 0 }) + ' ' + u[i];
  }
  const plural = (n, a, b) => (n > 1 ? b : a);

  // ---------- Défilement : molette et pavé tactile ----------
  // Cumul nécessaire pour un pas au pavé tactile, selon la sensibilité (1 = très peu sensible … 10 = très sensible).
  const WHEEL_TH = [300, 220, 160, 120, 90, 70, 55, 40, 30, 20];
  const wheelThreshold = () => WHEEL_TH[Math.max(1, Math.min(10, Number(S.cfg && S.cfg.wheelSens) || 7)) - 1];
  function createStepper(onStep, onProgress) {
    let acc = 0, lastEvt = 0, locked = false, streak = 0, lastMouse = 0;
    return (e) => {
      const now = Date.now();
      const gap = now - lastEvt;
      lastEvt = now;
      streak = gap < 40 ? streak + 1 : 0; // rafale d'évènements rapprochés = pavé tactile
      if (gap > 200) { acc = 0; locked = false; } // nouveau geste
      if (locked) return;
      const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      if (streak < 2 && Math.abs(dy) >= 80 && Number.isInteger(dy)) { // cran de molette
        if (now - lastMouse < 300) return;
        lastMouse = now;
        onStep(dy < 0 ? 1 : -1);
        return;
      }
      if (acc && Math.sign(dy) !== Math.sign(acc)) acc = 0; // changement de sens
      acc += dy;
      const th = wheelThreshold();
      if (onProgress) onProgress(Math.min(1, Math.abs(acc) / th));
      if (Math.abs(acc) < th) return;
      onStep(acc < 0 ? 1 : -1);
      acc = 0;
      locked = true;
      if (onProgress) onProgress(0);
    };
  }
  const mainStepper = createStepper((dir) => { S.lastWheel = Date.now(); setPos(S.pos + dir); });


  const EXT = {
    doc: ['#2b579a', 'DOC'], docx: ['#2b579a', 'DOC'], odt: ['#2b579a', 'DOC'], rtf: ['#2b579a', 'DOC'],
    xls: ['#217346', 'XLS'], xlsx: ['#217346', 'XLS'], csv: ['#217346', 'CSV'], ods: ['#217346', 'XLS'],
    ppt: ['#d24726', 'PPT'], pptx: ['#d24726', 'PPT'], pdf: ['#d9363e', 'PDF'],
    txt: ['#6b7280', 'TXT'], md: ['#6b7280', 'MD'], log: ['#6b7280', 'LOG'],
    zip: ['#8a6d1f', 'ZIP'], rar: ['#8a6d1f', 'RAR'], '7z': ['#8a6d1f', '7Z'],
    mp3: ['#7a4fc4', 'MP3'], wav: ['#7a4fc4', 'WAV'], flac: ['#7a4fc4', 'FLAC'],
    mp4: ['#c0392b', 'MP4'], mkv: ['#c0392b', 'MKV'], avi: ['#c0392b', 'AVI'], mov: ['#c0392b', 'MOV'],
    exe: ['#444', 'EXE'], msi: ['#444', 'MSI'],
  };
  const IMG = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp']);
  const extOf = (n) => (n.includes('.') ? n.slice(n.lastIndexOf('.') + 1).toLowerCase() : '');

  // ---------- État ----------
  const S = {
    cfg: null,
    online: false,
    snaps: [], // du plus récent au plus ancien ; index de pile = 1..n, 0 = « Maintenant »
    pos: 0,
    root: 'desktop',
    path: '',
    sel: new Map(),
    filter: '',
    wins: new Map(),
    busy: false,
    thumbs: new Map(),
    lastWheel: 0,
  };
  const total = () => S.snaps.length + 1;
  const snapAt = (idx) => (idx === 0 ? null : S.snaps[idx - 1]);
  const rootObj = () => (S.cfg.sources || []).find((s) => s.id === S.root);
  const enabledSources = () => (S.cfg.sources || []).filter((s) => s.enabled !== false);

  // ---------- Mise à l'échelle de la scène ----------
  function fit() {
    const k = Math.min(window.innerWidth / 1280, (window.innerHeight - 8) / 800);
    $('#stage').style.transform = `scale(${k})`;
    S.scale = k;
  }
  window.addEventListener('resize', fit);

  // ---------- Notifications ----------
  let toastTimer;
  function toast(msg, err) {
    const t = $('#toast');
    t.replaceChildren(h('div', {}, msg));
    t.className = err ? 'err' : '';
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), err ? 7000 : 5000);
  }

  // ---------- Pile de fenêtres ----------
  function stageXY(e) {
    const r = $('#stage').getBoundingClientRect();
    return [(e.clientX - r.left) / S.scale, (e.clientY - r.top) / S.scale];
  }

  function makeWindow(idx) {
    const w = { idx, key: '', el: null };
    const title = h('b', {}, '');
    const chip = h('span', { class: 'chip' }, '');
    const btnRestore = h('button', { type: 'button', class: 'tbtn primary', onclick: () => doRestore('original') }, t('Restaurer'));
    const btnRestoreTo = h('button', { type: 'button', class: 'tbtn plain', onclick: () => doRestore('dir') }, t('Restaurer vers…'));
    const selText = h('span', { class: 'seltext' }, '');
    const back = h('button', { type: 'button', class: 'nav', 'aria-label': t('Dossier parent'), onclick: () => navigate(S.path.split('/').slice(0, -1).join('/')) }, '↑');
    const crumbs = h('div', { class: 'crumbs' });
    const search = h('input', { type: 'text', class: 'search', placeholder: t('Rechercher dans ce dossier'), 'aria-label': t('Rechercher'), oninput: (e) => { S.filter = e.target.value.toLowerCase(); redrawFront(); } });
    const side = h('div', { class: 'side' });
    const grid = h('div', { class: 'grid' });
    const files = h('div', { class: 'files' }, h('button', { type: 'button', class: 'bgclick', 'aria-label': t('Désélectionner'), onclick: () => clearSel() }), grid);
    const status = h('div', { class: 'status' }, '');
    const el = h('div', { class: 'win' },
      h('div', { class: 'titlebar' }, h('span', { class: 'fold' }), title, chip),
      h('div', { class: 'toolbar' }, btnRestoreTo, h('span', { class: 'grow' }), selText),
      h('div', { class: 'addr' }, back, crumbs, search),
      h('div', { class: 'body' }, side, files),
      status
    );
    Object.assign(w, { el, title, chip, btnRestore, btnRestoreTo, selText, back, crumbs, search, side, grid, files, status, entries: [] });
    return w;
  }

  function ensureWindows() {
    const n = total();
    for (let i = 0; i < n; i++) {
      const near = i >= S.pos - 1 && i <= S.pos + 7;
      if (near && !S.wins.has(i)) {
        const w = makeWindow(i);
        S.wins.set(i, w);
        $('#windows').append(w.el);
      } else if (!near && S.wins.has(i)) {
        S.wins.get(i).el.remove();
        S.wins.delete(i);
      }
    }
    for (const [i, w] of [...S.wins]) if (i >= n) { w.el.remove(); S.wins.delete(i); }
  }

  function applyStack() {
    for (const [i, w] of S.wins) {
      const d = i - S.pos;
      const s = w.el.style;
      if (d < 0) {
        s.transform = 'translateY(120px) scale(1.12)'; s.opacity = 0; s.filter = ''; s.zIndex = 50 + i;
      } else if (d <= 3) {
        // Les fenêtres plus anciennes se découvrent par le haut, comme une pile : 16 px de décalage chacune.
        s.transform = `translateY(${-16 * d}px) scale(${(1 - 0.03 * d).toFixed(3)})`;
        s.opacity = (1 - 0.17 * d).toFixed(2);
        s.filter = `brightness(${(1 - 0.08 * d).toFixed(2)})`;
        s.zIndex = 100 - d;
      } else {
        s.transform = 'translateY(-56px) scale(.9)'; s.opacity = 0; s.filter = ''; s.zIndex = 1;
      }
      w.el.classList.toggle('front', d === 0);
      w.el.setAttribute('aria-hidden', d === 0 ? 'false' : 'true');
      w.el.inert = d !== 0;
      w.chip.textContent = i === 0 ? t('Maintenant · état actuel du disque') : fullDate(snapAt(i).time);
      w.title.textContent = rootObj() ? t(rootObj().label) : '';
    }
  }

  function crumbParts() {
    return [{ label: t(rootObj().label), path: '' }].concat(
      S.path.split('/').filter(Boolean).map((seg, i, arr) => ({ label: seg, path: arr.slice(0, i + 1).join('/') }))
    );
  }

  function fillChrome(w) {
    // fil d'Ariane
    const parts = crumbParts();
    const kids = [];
    parts.forEach((p, i) => {
      if (i) kids.push(h('span', { class: 'sp' }, '›'));
      kids.push(h('button', { type: 'button', onclick: () => navigate(p.path) }, p.label));
    });
    w.crumbs.replaceChildren(...kids);
    w.back.disabled = !S.path;
    // barre latérale : dossiers sauvegardés
    const side = [h('div', { class: 'h' }, t('Dossiers sauvegardés'))];
    for (const src of enabledSources()) {
      side.push(h('button', { type: 'button', class: src.id === S.root ? 'on' : '', onclick: () => { S.root = src.id; S.path = ''; clearSel(true); reloadFront(); } }, t(src.label)));
    }
    side.push(h('div', { class: 'h' }, t('Support')));
    side.push(h('div', { class: 'usb' }, S.cfg.destPath ? `${S.cfg.destLabel ? '« ' + S.cfg.destLabel + ' » ' : t('Lecteur') + ' '}(${S.cfg.destPath.slice(0, 2)})${S.user ? ' · ' + S.user : ''}` : '—'));
    w.side.replaceChildren(...side);
    // boutons selon contexte
    const live = w.idx === 0;
    w.btnRestore.disabled = live || S.sel.size === 0;
    w.btnRestoreTo.disabled = live || S.sel.size === 0;
    w.selText.textContent = live
      ? t('Remontez dans le temps pour restaurer')
      : S.sel.size
      ? tn(S.sel.size, '{n} élément sélectionné', '{n} éléments sélectionnés')
      : t('Aucune sélection');
    if (w.search.value !== S.filter) w.search.value = S.filter;
  }

  function sortEntries(list) {
    return list.slice().sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, I18N.locale, { numeric: true, sensitivity: 'base' }) : a.isDir ? -1 : 1));
  }

  function iconFor(e) {
    if (e.isDir) return h('span', { class: 'ico-folder', 'aria-hidden': 'true' }, h('i'), h('b'));
    const ext = extOf(e.name);
    if (IMG.has(ext)) {
      const span = h('span', { class: 'ico-img', 'aria-hidden': 'true' });
      return span;
    }
    const m = EXT[ext] || ['#5b6573', (ext || 'FIC').slice(0, 3).toUpperCase()];
    return h('span', { class: 'ico-doc', style: `background:${m[0]}`, 'aria-hidden': 'true' }, m[1]);
  }

  function fillGrid(w) {
    const live = w.idx === 0;
    const list = sortEntries(w.entries).filter((e) => !S.filter || e.name.toLowerCase().includes(S.filter));
    if (!list.length) {
      w.grid.replaceChildren();
      w.files.querySelector('.empty')?.remove();
      const binEmpty = S.root === 'corbeille' && !w.entries.length;
      w.files.append(h('div', { class: 'empty' }, binEmpty
        ? t('La corbeille était vide à cette date. Fichier supprimé puis corbeille vidée ? Remontez encore dans le temps (molette ou flèches) : il réapparaîtra dans son dossier d’origine (Bureau, Documents…) tant qu’il existait lors d’une sauvegarde.')
        : w.entries.length ? t('Aucun résultat.') : live ? t('Ce dossier est vide.') : t('Ce dossier est vide, ou n’existait pas à cette date.')));
    } else {
      w.files.querySelector('.empty')?.remove();
      w.grid.replaceChildren(
        ...list.map((e) => {
          const cell = h('button', {
            type: 'button',
            class: 'cell' + (S.sel.has(e.rel) ? ' sel' : ''),
            title: e.isDir ? e.name : `${e.name}\n${fmtSize(e.size)} · ${fullDate(e.mtime)}`,
            onclick: (ev) => { ev.stopPropagation(); select(e, ev.ctrlKey || ev.metaKey); },
            ondblclick: () => { if (e.isDir) navigate(e.rel); },
            oncontextmenu: (ev) => { ev.preventDefault(); ev.stopPropagation(); if (!S.sel.has(e.rel)) select(e, false); openMenu(ev); },
          }, iconFor(e), h('span', { class: 'nm' }, e.name), !live && e.missingNow ? h('span', { class: 'tag' }, t('Supprimé depuis')) : null);
          if (!e.isDir && IMG.has(extOf(e.name))) loadThumb(w, e, cell.querySelector('.ico-img'));
          return cell;
        })
      );
    }
    w.status.textContent = tn(w.entries.length, '{n} élément', '{n} éléments') +
      (!live && w.entries.some((e) => e.missingNow) ? ' · ' + tn(w.entries.filter((e) => e.missingNow).length, '{n} supprimé depuis', '{n} supprimés depuis') : '');
  }

  async function loadThumb(w, e, node) {
    const sid = snapAt(w.idx) ? snapAt(w.idx).id : null;
    const key = `${sid}|${S.root}|${e.rel}`;
    if (!S.thumbs.has(key)) S.thumbs.set(key, api.thumb({ snapshotId: sid, root: S.root, rel: e.rel }).catch(() => null));
    const url = await S.thumbs.get(key);
    if (url && node.isConnected) node.style.backgroundImage = `url("${url}")`;
  }

  function redrawFront() {
    const w = S.wins.get(S.pos);
    if (w) { fillChrome(w); fillGrid(w); }
  }

  async function reloadFront() {
    const w = S.wins.get(S.pos);
    if (!w || !rootObj()) return;
    const token = (w.token = (w.token || 0) + 1);
    const sid = snapAt(S.pos) ? snapAt(S.pos).id : null;
    let entries = [];
    try {
      entries = await api.listDir({ snapshotId: sid, root: S.root, rel: S.path });
    } catch (err) {
      // Le plus souvent : la clé vient d'être retirée. On rafraîchit l'état au lieu d'afficher une erreur technique.
      const r = await api.listSnapshots().catch(() => ({ online: false, snapshots: [] }));
      if (!r.online) {
        S.online = false;
        renderStatus();
        toast(t('Le support de sauvegarde a été retiré. Rebranchez la clé pour continuer à remonter dans le temps.'), true);
      } else toast(t('Lecture impossible : {e}', { e: err.message || err }), true);
    }
    if (token !== w.token) return;
    w.entries = entries;
    w.key = `${S.pos}|${S.root}|${S.path}`;
    fillChrome(w);
    fillGrid(w);
  }

  // ---------- Navigation dans le temps ----------
  function setPos(n) {
    n = Math.max(0, Math.min(total() - 1, n));
    if (n === S.pos) return;
    S.pos = n;
    clearSel(true);
    closeMenu();
    ensureWindows();
    applyStack();
    const w = S.wins.get(S.pos);
    if (w && w.key !== `${S.pos}|${S.root}|${S.path}`) reloadFront();
    else redrawFront();
    renderTimeline();
    renderBar();
  }

  function navigate(path) {
    S.path = path;
    S.filter = '';
    clearSel(true);
    reloadFront();
  }

  function renderBar() {
    $('#curdate').textContent = S.pos === 0 ? t('Maintenant') : tickLabel(snapAt(S.pos).time);
    const live = S.pos === 0;
    $('#btn-restore').disabled = live || S.sel.size === 0;
  }

  function renderTimeline() {
    const n = total();
    const span = 520;
    const spacing = n > 1 ? Math.min(64, span / (n - 1)) : 0;
    const step = spacing ? Math.max(1, Math.ceil(26 / spacing)) : 1;
    const line = $('#timeline-line');
    line.style.height = Math.max(spacing * (n - 1), 2) + 'px';
    line.style.top = 150 + span - spacing * (n - 1) + 'px';
    const kids = [];
    for (let i = 0; i < n; i++) {
      const on = i === S.pos;
      if (!on && i % step !== 0 && i !== n - 1) continue;
      const mini = !on && spacing < 26 && i % step !== 0;
      const label = i === 0 ? t('Maintenant') : tickLabel(snapAt(i).time);
      kids.push(h('button', { type: 'button', class: (on ? 'on ' : '') + (mini ? 'mini' : ''), style: `top:${150 + span - i * spacing - 12}px`, 'aria-label': label, 'aria-current': on ? 'true' : null, onclick: () => setPos(i) }, h('span', { class: 't' }, label), h('span', { class: 'd' })));
    }
    $('#timeline').replaceChildren(...kids);
    $('#btn-older').disabled = S.pos >= n - 1;
    $('#btn-newer').disabled = S.pos <= 0;
  }

  // ---------- Sélection ----------
  function select(e, additive) {
    if (additive) {
      if (S.sel.has(e.rel)) S.sel.delete(e.rel);
      else S.sel.set(e.rel, e);
    } else {
      S.sel = new Map([[e.rel, e]]);
    }
    closeMenu();
    redrawFront();
    renderBar();
  }
  function clearSel(silent) {
    if (!S.sel.size) return;
    S.sel = new Map();
    closeMenu();
    if (!silent) redrawFront();
    renderBar();
  }

  // ---------- Menu contextuel ----------
  function closeMenu() {
    $('#ctx').hidden = true;
  }
  function openMenu(ev) {
    const live = S.pos === 0;
    const ctx = $('#ctx');
    const n = S.sel.size;
    const kids = live
      ? [h('div', { class: 'note' }, t('Remontez dans le temps pour restaurer ce qui a été supprimé ou déplacé.')),
         h('button', { type: 'button', onclick: () => { closeMenu(); const e = [...S.sel.values()][0]; api.reveal({ root: S.root, rel: e.rel }); } }, t('Afficher dans l’Explorateur'))]
      : [h('button', { type: 'button', class: 'main', onclick: () => { closeMenu(); doRestore('original'); } }, n > 1 ? t('Restaurer {n} éléments', { n }) : t('Restaurer')),
         h('button', { type: 'button', onclick: () => { closeMenu(); doRestore('dir'); } }, t('Restaurer vers…'))];
    ctx.replaceChildren(...kids);
    const [x, y] = stageXY(ev);
    ctx.style.left = Math.min(x, 1280 - 240) + 'px';
    ctx.style.top = Math.min(y, 800 - 130) + 'px';
    ctx.hidden = false;
  }
  document.addEventListener('click', closeMenu);

  // ---------- Restauration ----------
  /** Favoris et accès rapide : remise en place automatique dans le profil, sans choisir de dossier. */
  async function restoreExtras(snap, items) {
    S.busy = true;
    toast(t('Remise en place de vos favoris et de l’accès rapide…'));
    try {
      const r = await api.restoreExtras({ snapshotId: snap.id, items });
      if (r.aborted) toast(t('Restauration interrompue : la clé a été retirée. Rebranchez-la et recommencez.'), true);
      else if (r.error) toast(t('Restauration impossible : {e}', { e: r.error }), true);
      else { sfx(r.errors.length || r.blocked.length ? 'error' : 'ok'); toast(r.message, !!(r.errors.length || r.blocked.length)); clearSel(); }
    } catch (err) {
      toast(t('Restauration impossible : le support de sauvegarde n’est plus accessible.'), true);
    }
    S.busy = false;
  }

  async function doRestore(mode) {
    if (S.pos === 0 || !S.sel.size || S.busy) return;
    const snap = snapAt(S.pos);
    const items = [...S.sel.values()].map((e) => ({ root: S.root, rel: e.rel }));
    let target = { mode: 'original' };
    if (S.root === 'corbeille' && mode !== 'dir') toast(t('Les éléments seront remis à leur emplacement d’origine.'));
    if (S.root === 'extras') return restoreExtras(snap, items);
    if (mode === 'dir') {
      const dir = await api.pickFolder({ title: t('Restaurer vers…') });
      if (!dir) return;
      target = { mode: 'dir', targetDir: dir };
    }
    try {
      const pf = await api.restorePreflight({ snapshotId: snap.id, items, target });
      let conflict = 'keep-both';
      if (pf.conflicts > 0) {
        conflict = await askConflict(pf);
        if (!conflict) return;
      }
      S.busy = true;
      toast(t('Restauration en cours…'));
      let r;
      try {
        r = await api.restore({ snapshotId: snap.id, items, target, conflict });
      } catch (err) {
        S.busy = false;
        toast(t('Restauration impossible : le support de sauvegarde n’est plus accessible. Rebranchez la clé puis réessayez.'), true);
        await refreshSnaps();
        return;
      }
      S.busy = false;
      const done = r.restored + r.replaced + r.kept;
      if (r.aborted) {
        toast(t('Restauration interrompue : la clé a été retirée ({x} avant l’interruption). Rebranchez-la et recommencez : les fichiers déjà restaurés seront ignorés.', { x: tn(done, '{n} élément restauré', '{n} éléments restaurés') }), true);
        await refreshSnaps();
        return;
      }
      sfx(r.errors.length ? 'error' : 'ok');
      if (r.errors.length) toast(t('{done} restauré(s), {err} en erreur (fichier verrouillé ou accès refusé).', { done, err: r.errors.length }), true);
      else if (!done) toast(t('Rien à restaurer : les fichiers sont déjà identiques.'));
      else toast(tn(done, '{n} élément restauré', '{n} éléments restaurés') + ' ' + t(mode === 'dir' ? 'dans le dossier choisi' : 'à leur emplacement d’origine') + '.');
      if (done && mode === 'original') {
        // retour au présent, comme Time Machine, pour voir le résultat
        S.sel = new Map();
        S.wins.forEach((w) => (w.key = ''));
        setTimeout(() => setPos(0), 500);
      } else {
        clearSel();
      }
    } catch (err) {
      S.busy = false;
      toast(t('Restauration impossible : {e}', { e: err.message || err }), true);
    }
  }

  function askConflict(pf) {
    return new Promise((resolve) => {
      const close = (v) => { $('#modal-host').replaceChildren(); resolve(v); };
      const opt = (label, sub, v, primary) => h('button', { type: 'button', class: 'btn' + (primary ? ' primary' : ''), onclick: () => close(v), title: sub }, label);
      $('#modal-host').replaceChildren(
        h('div', { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Fichiers déjà présents') },
          h('div', { class: 'dlg', style: 'width:520px' },
            h('h2', {}, t('Des fichiers existent déjà')),
            h('p', {}, tn(pf.conflicts, '{n} fichier existe déjà à cet emplacement avec un contenu différent. Que faire ?', '{n} fichiers existent déjà à cet emplacement avec un contenu différent. Que faire ?')),
            h('div', { class: 'foot', style: 'flex-wrap:wrap' },
              opt(t('Annuler'), '', null),
              opt(t('Ignorer'), t('Ne pas toucher aux fichiers existants'), 'skip'),
              opt(t('Remplacer'), t('Écraser par la version sauvegardée'), 'replace'),
              opt(t('Garder les deux'), t('Restaurer sous un nom « (restauré …) »'), 'keep-both', true)
            )
          )
        )
      );
    });
  }

  // ---------- Sauvegarde ----------
  function renderStatus(progress) {
    const chip = $('#status-chip');
    chip.className = S.online ? '' : 'off';
    if (progress) {
      const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
      chip.replaceChildren(h('span', { class: 'dot' }), progress.phase === 'scan' ? t('Analyse des dossiers…') : progress.phase === 'sync' ? t('Envoi vers le réseau…') : t('Sauvegarde {done} / {total}', { done: progress.done, total: progress.total }), h('span', { class: 'bar' }, h('i', { style: `width:${pct}%` })));
      return;
    }
    const last = S.snaps[0];
    chip.replaceChildren(h('span', { class: 'dot' }), (S.online ? (last ? t('Dernière sauvegarde : {t}', { t: tickLabel(last.time) }) : t('Aucune sauvegarde pour l’instant')) : S.locked ? t('Disque verrouillé (BitLocker)') : t('Support de sauvegarde absent')) + (S.pending ? ' · ' + tn(S.pending, '{n} en attente d’envoi', '{n} en attente d’envoi') : ''));
    $('#btn-backup').disabled = !S.online || S.running;
    const banner = $('#banner');
    banner.hidden = S.online;
    const L = S.cfg.destPath ? S.cfg.destPath.slice(0, 2) : '';
    if (S.locked) {
      banner.replaceChildren(t('Le disque de sauvegarde {L} est chiffré et verrouillé : la sauvegarde et la restauration sont impossibles tant qu’il n’est pas déverrouillé.', { L }) + ' ', h('button', { type: 'button', class: 'pill', style: 'margin-left:10px', onclick: () => openUnlock({ letter: L, path: S.cfg.destPath, label: t('Disque de sauvegarde') }, async () => { await refreshSnaps(); }) }, t('Déverrouiller…')));
    } else if (S.cfg.netEnabled && S.cfg.netPath) banner.textContent = t('Ni la clé ni le chemin réseau ne répondent : les sauvegardes sont mises en attente sur cet ordinateur et seront envoyées dès le retour du support.');
    else banner.textContent = L ? t('Aucun support externe détecté (lecteur {L}) : la sauvegarde et la restauration sont impossibles. Branchez la clé USB ou le disque externe.', { L }) : t('Aucun support externe détecté : la sauvegarde et la restauration sont impossibles. Branchez la clé USB ou le disque externe.');
  }

  async function backupNow() {
    S.running = true;
    renderStatus({ phase: 'scan', done: 0, total: 0 });
    const r = await api.backupNow();
    S.running = false;
    if (r && r.error) { toast(r.error, true); sfx('error'); } else if (r && !r.busy) sfx('ok');
    await refreshSnaps();
    return r;
  }

  async function refreshSnaps() {
    const r = await api.listSnapshots();
    S.online = r.online;
    S.locked = !!r.locked;
    S.pending = r.pending || 0;
    S.snaps = r.snapshots;
    if (S.pos >= total()) S.pos = total() - 1;
    ensureWindows();
    applyStack();
    renderTimeline();
    renderBar();
    renderStatus();
    const w = S.wins.get(S.pos);
    if (w) await reloadFront();
  }

  function onEvent(m) {
    if (m.type === 'progress') renderStatus(m);
    else if (m.type === 'backup-done') {
      S.running = false;
      const open = m.skipped ? ' ' + tn(m.skipped, '{n} fichier ouvert ou en cours d’écriture sera sauvegardé au prochain passage.', '{n} fichiers ouverts ou en cours d’écriture seront sauvegardés au prochain passage.') : '';
      if (m.queued) toast(t('Réseau injoignable : la sauvegarde est mise en attente sur cet ordinateur et sera envoyée dès le retour du réseau.'));
      else if (m.changed) toast(t('Sauvegarde terminée : {a} nouveau(x), {m} modifié(s), {d} supprimé(s).', { a: m.added, m: m.modified, d: m.deleted }) + open);
      else if (m.skipped) toast(open.trim());
      refreshSnaps();
    } else if (m.type === 'state') {
      if ('running' in m) { S.running = m.running; if (!m.running) renderStatus(); }
      if ('pending' in m) { S.pending = m.pending; renderStatus(); }
      if ('netOnline' in m) {
        if (m.netOnline && S.netOnline === false && S.cfg.netEnabled) toast(t(m.pending ? 'Réseau retrouvé : envoi des sauvegardes en attente…' : 'Réseau retrouvé.'));
        if (!m.netOnline && S.netOnline && S.cfg.netEnabled) toast(t('Réseau perdu : les sauvegardes seront mises en attente sur cet ordinateur.'), true);
        S.netOnline = m.netOnline;
      }
      if (m.syncError) toast(t('Envoi vers le réseau interrompu : {e}', { e: m.syncError }), true);
      if ('online' in m) {
        const was = S.online;
        S.online = m.online;
        S.locked = !!m.locked;
        if (was && !m.online && !m.locked) toast(t('Le support de sauvegarde a été débranché.'), true);
        else if (!was && m.online) toast(t('Support de sauvegarde détecté.'));
        refreshSnaps();
      }
      if (m.relocated) {
        toast(t('Clé retrouvée sur le lecteur {L} (la lettre avait changé).', { L: m.relocated.slice(0, 2) }));
        api.getState().then((st) => { S.cfg = st.config; renderStatus(); });
      }
    } else if (m.type === 'purged') {
      if (m.error) toast(t('Nettoyage automatique impossible : {e}', { e: m.error }), true);
      else if (m.deleted.length) {
        toast(tn(m.deleted.length, 'Place libérée automatiquement : {n} ancienne sauvegarde supprimée ({size}).', 'Place libérée automatiquement : {n} anciennes sauvegardes supprimées ({size}).').replace('{size}', fmtSize(m.freedBytes)));
        refreshSnaps();
      }
    } else if (m.type === 'error') toast(m.message, true);
  }

  // ---------- Assistant / réglages ----------
  async function openSetup(first) {
    const st = await api.getState();
    const cfg = JSON.parse(JSON.stringify(st.config));
    cfg.retention = Object.assign({ mode: 'smart', maxAgeDays: 0 }, cfg.retention);
    if (cfg.autoReclaim === undefined) cfg.autoReclaim = true;
    cfg.wheelSens = Number(cfg.wheelSens) || 7;
    cfg.sounds = cfg.sounds !== false;
    cfg.netEnabled = !!cfg.netEnabled;
    cfg.netPath = cfg.netPath || '';
    cfg.spoolPath = cfg.spoolPath || '';
    let useUsb = !!cfg.destPath || !cfg.netEnabled;
    let codeInfo = null;
    if (!first) api.codeStatus().then((c) => { codeInfo = c; const top = $('#setup-dlg') && $('#setup-dlg').scrollTop; if ($('#setup-dlg')) { draw(); $('#setup-dlg').scrollTop = top; } }).catch(() => {});
    // Une autre clé a pris la lettre du disque de sauvegarde : on ne la présélectionne surtout pas.
    const foreign = !!st.foreign;
    const oldPath = cfg.destPath;
    if (foreign) cfg.destPath = '';
    let drives = [];
    let loadingDrives = true;
    let showAll = false;
    let diag = '';
    let space = null;
    const spaceText = (r) =>
      !r ? t('Calcul de l’espace utilisé…')
        : r.error ? r.error
        : t('Backin-Time utilise {size} pour {n}', { size: fmtSize(r.usedBytes), n: tn(r.kept + r.deleted.length, '{n} sauvegarde', '{n} sauvegardes') }) + (r.totalBytes ? ' · ' + t('{free} libres sur {total}', { free: fmtSize(r.freeBytes), total: fmtSize(r.totalBytes) }) : '');
    if (!first) api.purgePreview(cfg.retention).then((r) => { space = r; const el = $('#space-info'); if (el) el.textContent = spaceText(r); });
    const sizeTxt = (d) => (d.size ? ' · ' + t('{free} libres sur {total}', { free: fmtSize(d.free), total: fmtSize(d.size) }) : '');
    const draw = () => {
      const pick = (d) => { cfg.destPath = d.path; draw(); };
      const shown = drives.filter((d) => showAll || d.external);
      const hiddenCount = drives.length - drives.filter((d) => d.external).length;
      const driveRows = shown.map((d) => d.locked ?
        h('div', { class: 'row', role: 'button', tabindex: 0, onclick: () => openUnlock(d, async (u) => { drives = await api.listDrives(); cfg.destPath = u.path; draw(); }) },
          h('b', {}, `🔒 ${t('Lecteur')} ${d.letter}`), h('span', { class: 'p' }, `${d.label} · ${t('chiffré (BitLocker), verrouillé')}`), h('small', {}, t('Cliquez pour le déverrouiller'))) :
        h('div', { class: 'row' + (cfg.destPath === d.path ? ' on' : ''), role: 'radio', tabindex: 0, 'aria-checked': String(cfg.destPath === d.path), onclick: () => pick(d), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(d); } } },
          h('b', {}, `${t('Lecteur')} ${d.letter}`), h('span', { class: 'p' }, d.quick ? t('détails en cours de lecture…') : `${d.label}${d.fs ? ' · ' + d.fs : ''}${d.external ? '' : ' · ' + t('disque interne ?')}`), h('small', {}, d.size ? t('{free} libres sur {total}', { free: fmtSize(d.free), total: fmtSize(d.size) }) : '')));
      const missing = foreign || (cfg.destPath && !drives.some((d) => d.path === cfg.destPath));
      const loading = h('div', { class: 'p', style: 'font-size:12.5px;color:#555;margin-bottom:6px' }, t('Recherche des lecteurs…'), h('div', { class: 'prog indet' }, h('i')));
      const noDrive = h('div', { class: 'warn', role: 'alert' }, h('b', {}, t('Aucune clé USB ni disque externe détecté.') + ' '), t('La sauvegarde est impossible sans support externe : branchez-en un, il apparaîtra ici automatiquement.'),
        h('div', { style: 'margin-top:6px;font-size:11.5px;color:#6b5200' }, t('Détail technique') + ' : ' + (diag || '…')));
      const more = hiddenCount > 0 && !showAll ? h('button', { type: 'button', class: 'btn', style: 'margin-top:4px', onclick: () => { showAll = true; draw(); } }, t('Mon disque n’apparaît pas ? Afficher les {n} autre(s) disque(s)', { n: hiddenCount })) : null;
      const srcRows = cfg.sources.map((s) =>
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: s.enabled !== false, onchange: (e) => { s.enabled = e.target.checked; } }), h('span', {}, `${t(s.label)} `), h('span', { class: 'p', style: 'color:#777;font-size:11.5px' }, s.path)));
      const canSave = () => (((useUsb && cfg.destPath && drives.some((d) => d.path === cfg.destPath && !d.locked)) || (cfg.netEnabled && cfg.netPath.trim())) && cfg.sources.some((s) => s.enabled !== false));
      const refreshSave = () => { const b = $('#setup-save'); if (b) b.disabled = !canSave(); };
      const pathRow = (id, value, placeholder, onInput, browseTitle) => h('div', { style: 'display:flex;gap:8px;margin:4px 0 6px' },
        h('input', { type: 'text', id, value, placeholder, spellcheck: 'false', style: 'flex:1;padding:7px 9px;border:1px solid #b9c2d3;border-radius:8px;font:inherit', oninput: (e) => { onInput(e.target.value); refreshSave(); } }),
        h('button', { type: 'button', class: 'btn', onclick: async () => { const p = await api.pickFolder({ title: browseTitle }); if (p) { onInput(p); $('#' + id).value = p; refreshSave(); } } }, t('Parcourir…')));
      const netBlock = h('div', { style: 'margin-top:8px' },
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: cfg.netEnabled, onchange: (e) => { cfg.netEnabled = e.target.checked; draw(); } }), t('Sauvegarder sur un chemin réseau (partage SMB, lecteur réseau…)')),
        ...(cfg.netEnabled ? [
          h('div', { class: 'p', style: 'font-size:12px;color:#666;margin:0 0 2px' }, t('Lettre de lecteur ({a}) ou chemin absolu ({b}). Si le réseau est perdu, les sauvegardes sont gardées sur cet ordinateur puis envoyées dès son retour.', { a: 'Z:\\Sauvegardes', b: '\\\\serveur\\partage\\Sauvegardes' })),
          pathRow('net-path', cfg.netPath, '\\\\serveur\\partage\\Sauvegardes', (v) => { cfg.netPath = v; }, t('Choisir le dossier réseau')),
          h('div', { style: 'display:flex;align-items:center;gap:10px;margin-bottom:6px' },
            h('button', { type: 'button', class: 'btn', onclick: async () => { const m = $('#net-msg'); m.textContent = t('Test en cours…'); m.style.color = '#555'; const r = await api.testNet(cfg.netPath); m.textContent = r.ok ? t('Chemin réseau accessible en écriture.') : r.error; m.style.color = r.ok ? '#17803d' : '#a33'; } }, t('Tester la connexion')),
            h('span', { id: 'net-msg', style: 'font-size:12px' }, '')),
          h('div', { class: 'p', style: 'font-size:12px;color:#666;margin:6px 0 0' }, t('Réserve en cas de coupure réseau (facultatif) : si le disque de cet ordinateur manque de place, les sauvegardes en attente sont écrites ici (disque externe).')),
          pathRow('spool-path', cfg.spoolPath, 'E:\\', (v) => { cfg.spoolPath = v; }, t('Choisir le support de réserve')),
        ] : []));
      const codeBlock = first ? null : h('div', {},
        h('div', { class: 'p', style: 'font-size:12px;color:#666;margin:0 0 6px;line-height:1.4' }, t('Code de réplication (facultatif) : il est exigé pour ouvrir vos sauvegardes depuis un autre PC ou une autre session Windows. Sans code, l’ouverture reste libre.')),
        !codeInfo || !codeInfo.available ? h('div', { class: 'p', style: 'font-size:12px;color:#8a6d00' }, t('Branchez le support de sauvegarde pour définir un code.')) :
          h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:center' },
            ...(codeInfo.protected ? [h('input', { type: 'password', id: 'code-cur', placeholder: t('Code actuel'), autocomplete: 'off', style: 'padding:7px 9px;border:1px solid #b9c2d3;border-radius:8px;font:inherit;width:150px' })] : []),
            h('input', { type: 'password', id: 'code-new', placeholder: t('Nouveau code (6 caractères min.)'), autocomplete: 'off', style: 'padding:7px 9px;border:1px solid #b9c2d3;border-radius:8px;font:inherit;width:220px' }),
            h('button', { type: 'button', class: 'btn', onclick: async () => { const r = await api.codeSet({ code: $('#code-new').value, current: $('#code-cur') ? $('#code-cur').value : '' }); if (r.error) return toast(r.error, true); codeInfo = { available: true, protected: true }; toast(t('Code de réplication enregistré. Notez-le : il est indispensable sur un autre PC.')); draw(); } }, codeInfo.protected ? t('Changer le code') : t('Définir le code')),
            ...(codeInfo.protected ? [h('button', { type: 'button', class: 'btn', onclick: async () => { const r = await api.codeSet({ code: '', current: $('#code-cur').value }); if (r.error) return toast(r.error, true); codeInfo = { available: true, protected: false }; toast(t('Code de réplication retiré.')); draw(); } }, t('Retirer le code'))] : [])));
      const prog = h('div', { id: 'setup-prog', hidden: true }, h('div', { class: 'prog' }, h('i')), h('div', { id: 'setup-prog-t', style: 'font-size:12.5px;color:#555' }, ''));
      const save = h('button', { type: 'button', class: 'btn primary', id: 'setup-save', disabled: !canSave(), onclick: async () => {
        save.disabled = true;
        const chosen = drives.find((d) => d.path === cfg.destPath);
        const saved = await api.saveConfig({ destPath: useUsb ? cfg.destPath : '', destLabel: useUsb && chosen && chosen.label ? chosen.label : (cfg.destLabel || ''), netEnabled: cfg.netEnabled, netPath: cfg.netPath, spoolPath: cfg.spoolPath, sources: cfg.sources, intervalMin: cfg.intervalMin, autoBackup: cfg.autoBackup, launchAtLogin: cfg.launchAtLogin, retention: cfg.retention, autoReclaim: cfg.autoReclaim, wheelSens: cfg.wheelSens, sounds: cfg.sounds });
        if (saved && saved.error) { toast(saved.error, true); save.disabled = false; return; }
        S.cfg = (await api.getState()).config;
        if (!S.rootOk()) S.root = enabledSources()[0].id;
        if (first) {
          $('#setup-prog').hidden = false;
          const off = api.onEvent((m) => {
            if (m.type !== 'progress') return;
            const pct = m.total ? Math.round((m.done / m.total) * 100) : 0;
            $('#setup-prog .prog i').style.width = pct + '%';
            $('#setup-prog-t').textContent = m.phase === 'scan' ? t('Analyse de vos dossiers…') : t('Copie des fichiers : {done} / {total}', { done: m.done, total: m.total });
          });
          const r = await api.backupNow();
          off();
          if (r && r.error) { toast(r.error, true); save.disabled = false; return; }
        }
        $('#modal-host').replaceChildren();
        await refreshSnaps();
        if (first) toast(t('Première sauvegarde terminée. Utilisez la molette pour remonter dans le temps.'));
      } }, first ? t('Commencer la sauvegarde') : t('Enregistrer'));
      $('#modal-host').replaceChildren(
        h('div', { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Réglages de sauvegarde') },
          h('div', { class: 'dlg', id: 'setup-dlg' },
            h('h2', {}, first ? t('Bienvenue dans Backin-Time') : t('Réglages')),
            h('p', {}, t('Backin-Time copie vos dossiers personnels sur un support externe et conserve chaque version : vous pourrez revenir dans le temps et récupérer ce qui a été supprimé ou déplacé.')),
            first ? h('button', { type: 'button', class: 'btn', style: 'margin-bottom:6px', onclick: () => openRecover() }, t('J’ai déjà des sauvegardes (nouveau PC)…')) : null,
            h('h3', {}, t('1. Où sauvegarder ?')),
            h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: useUsb, onchange: (e) => { useUsb = e.target.checked; draw(); } }), t('Sauvegarder sur une clé USB ou un disque externe')),
            ...(!useUsb ? [] : [
            h('p', { style: 'font-size:12.5px;color:#666;margin:0 0 6px' }, t('Choisissez la lettre du lecteur externe (clé USB ou disque externe). Le disque de l’ordinateur n’est pas proposé : une sauvegarde au même endroit que les fichiers ne protège de rien.')),
            ...(loadingDrives ? [loading] : []),
            ...(shown.length ? driveRows : loadingDrives ? [] : [noDrive]),
            more,
            !loadingDrives && missing && shown.length ? h('div', { class: 'warn' }, (cfg.destLabel ? t('Votre disque de sauvegarde « {label} » n’est pas branché', { label: cfg.destLabel }) : t('Votre disque de sauvegarde n’est pas branché')) + (foreign ? ' ' + t('(la lettre {L} est maintenant utilisée par un autre disque)', { L: oldPath.slice(0, 2) }) : '') + '. ' + t('Rebranchez-le : il est reconnu par son identité, quelle que soit sa lettre. Ou choisissez un des lecteurs ci-dessus.')) : null]),
            netBlock,
            h('h3', {}, t('2. Quoi sauvegarder ?')),
            ...srcRows,
            h('button', { type: 'button', class: 'btn', onclick: async () => { const p = await api.pickFolder({ title: t('Ajouter un dossier à sauvegarder') }); if (p) { const base = p.split(/[\\/]/).filter(Boolean).pop() || t('Dossier'); cfg.sources.push({ id: 'custom' + Date.now().toString(36), label: base, path: p, enabled: true }); draw(); } } }, t('Ajouter un dossier…')),
            h('h3', {}, t('3. Quand ?')),
            h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: cfg.autoBackup, onchange: (e) => { cfg.autoBackup = e.target.checked; } }), t('Sauvegarder automatiquement quand la clé USB est branchée')),
            h('label', { class: 'chk' }, t('Toutes les') + ' ', h('select', { 'aria-label': t('Fréquence'), onchange: (e) => { cfg.intervalMin = Number(e.target.value); } },
              ...[[15, '15 minutes'], [30, '30 minutes'], [60, 'heure'], [240, '4 heures'], [1440, '24 heures']].map(([v, l]) => h('option', { value: v, selected: cfg.intervalMin === v }, t(l))))),
            h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: cfg.launchAtLogin, onchange: (e) => { cfg.launchAtLogin = e.target.checked; } }), t('Démarrer Backin-Time avec Windows (en arrière-plan)')),
            h('h3', {}, t('Défilement et sons')),
            h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: cfg.sounds, onchange: (e) => { cfg.sounds = e.target.checked; S.cfg.sounds = cfg.sounds; if (cfg.sounds) sfx('click'); } }), t('Sons des boutons et des confirmations')),
            h('label', { class: 'chk', style: 'display:flex;align-items:center;gap:10px' }, t('Sensibilité') + ' ', h('input', { type: 'range', min: 1, max: 10, step: 1, value: cfg.wheelSens, 'aria-label': t('Sensibilité du défilement'), style: 'flex:1', oninput: (e) => { cfg.wheelSens = Number(e.target.value); S.cfg.wheelSens = cfg.wheelSens; $('#wheel-val').textContent = cfg.wheelSens; } }), h('b', { id: 'wheel-val' }, String(cfg.wheelSens))),
            h('div', { class: 'p', style: 'font-size:12px;color:#666;margin:0 0 6px' }, t('Faites défiler au pavé tactile ou à la molette dans la zone ci-dessous : chaque « pas » correspond à un saut dans le temps. Trop de pas pour un petit geste : baissez la sensibilité. Pas assez : augmentez-la.')),
            h('div', { id: 'wheel-test', tabindex: 0, style: 'border:1.5px dashed #9aa7bd;border-radius:10px;padding:12px;text-align:center;color:#445;cursor:ns-resize;user-select:none' },
              h('div', {}, t('Zone de test — défilez ici')),
              h('div', { style: 'height:8px;background:#e3e8f1;border-radius:4px;margin:8px 0;overflow:hidden' }, h('i', { id: 'wheel-bar', style: 'display:block;height:100%;width:0;background:#268cff' })),
              h('div', { id: 'wheel-count' }, t('Pas détectés : {n}', { n: 0 }))),
            h('h3', {}, t('4. Conservation et espace')),
            h('label', { class: 'chk' }, t('Conserver') + ' ', h('select', { 'aria-label': t('Politique de conservation'), onchange: (e) => { cfg.retention.mode = e.target.value; } },
              h('option', { value: 'smart', selected: cfg.retention.mode === 'smart' }, t('intelligemment (recommandé)')),
              h('option', { value: 'keep-all', selected: cfg.retention.mode === 'keep-all' }, t('toutes les sauvegardes')))),
            h('div', { class: 'p', style: 'font-size:12px;color:#666;line-height:1.4;margin:0 0 6px' }, t('Intelligent : toutes les sauvegardes des dernières 24 h, puis une par jour pendant un mois, une par semaine pendant un an, puis une par mois. Vos fichiers restent récupérables ; seules les sauvegardes intermédiaires disparaissent.')),
            h('label', { class: 'chk' }, t('Supprimer les sauvegardes de plus de') + ' ', h('select', { 'aria-label': t('Âge maximal'), onchange: (e) => { cfg.retention.maxAgeDays = Number(e.target.value); } },
              ...[[0, 'jamais (tant que la place suffit)'], [365, '1 an'], [730, '2 ans'], [1825, '5 ans']].map(([v, l]) => h('option', { value: v, selected: cfg.retention.maxAgeDays === v }, t(l))))),
            h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: cfg.autoReclaim, onchange: (e) => { cfg.autoReclaim = e.target.checked; } }), t('Libérer de la place automatiquement quand la clé est presque pleine (supprime les plus anciennes sauvegardes)')),
            first ? null : h('div', { style: 'display:flex;align-items:center;gap:12px;margin-top:6px' },
              h('button', { type: 'button', class: 'btn', onclick: () => openPurge(cfg.retention) }, t('Nettoyer maintenant…')),
              h('span', { id: 'space-info', style: 'font-size:12px;color:#555' }, spaceText(space))),
            first ? null : h('h3', {}, t('5. Sécurité et récupération')),
            codeBlock,
            first ? null : h('button', { type: 'button', class: 'btn', style: 'margin-top:8px', onclick: () => openRecover() }, t('Récupérer des sauvegardes d’un autre PC…')),
            prog,
            h('div', { class: 'foot' }, first ? null : h('button', { type: 'button', class: 'btn', onclick: () => $('#modal-host').replaceChildren() }, t('Annuler')), save)
          )
        )
      );
    };
    const sig = (l) => l.map((d) => d.path + (d.locked ? 'L' : '') + (d.external ? 'E' : '')).join('|');
    const autoPick = () => { if (foreign) return; const ok = drives.filter((d) => !d.locked && d.external); if (!ok.some((d) => d.path === cfg.destPath) && ok.length === 1) cfg.destPath = ok[0].path; };
    draw(); // la fenêtre s'affiche tout de suite ; les lettres de lecteur (instantané) puis les détails (PowerShell) arrivent ensuite
    api.listDrivesQuick().then((q) => {
      if (!loadingDrives || !$('#setup-dlg')) return;
      // Le lecteur déjà configuré est reconnu tout de suite, sans attendre PowerShell.
      drives = q.map((d) => (d.path === cfg.destPath && S.driveInfo ? { ...S.driveInfo, quick: false } : d));
      autoPick();
      const top = $('#setup-dlg').scrollTop; draw(); if ($('#setup-dlg')) $('#setup-dlg').scrollTop = top;
    }).catch(() => {});
    api.listDrives().then(async (d) => {
      drives = d.length ? d : drives; // détection détaillée en échec : on garde la liste instantanée
      loadingDrives = false;
      S.driveInfo = drives.find((x) => x.path === cfg.destPath) || S.driveInfo;
      diag = await api.driveDiag().catch(() => '');
      autoPick();
      if (!drives.some((x) => x.external) && drives.length) showAll = false;
      if ($('#setup-dlg')) { const top = $('#setup-dlg').scrollTop; draw(); if ($('#setup-dlg')) $('#setup-dlg').scrollTop = top; }
    });
    S.cfg.wheelSens = cfg.wheelSens;
    // Zone de test du défilement (elle survit aux redessins de la fenêtre : délégation sur le conteneur).
    let tested = 0;
    S.testStepper = createStepper(
      () => { tested++; const c = $('#wheel-count'); if (c) c.textContent = t('Pas détectés : {n}', { n: tested }); },
      (v) => { const b = $('#wheel-bar'); if (b) b.style.width = Math.round(v * 100) + '%'; }
    );
    // Détecte le branchement / débranchement d'une clé pendant que la fenêtre est ouverte.
    const poll = setInterval(async () => {
      const dlg = $('#setup-dlg');
      if (!dlg) return clearInterval(poll);
      const prog = $('#setup-prog');
      if (prog && !prog.hidden) return;
      if (loadingDrives) return;
      const q = await api.listDrivesQuick().catch(() => null);
      if (q && q.map((d) => d.path).join('|') === drives.map((d) => d.path).join('|')) return; // rien n'a changé : pas de PowerShell
      const next = await api.listDrives();
      if (sig(next) === sig(drives)) return;
      const top = dlg.scrollTop;
      drives = next;
      autoPick();
      draw();
      const d2 = $('#setup-dlg');
      if (d2) d2.scrollTop = top;
    }, 3000);
  }

  // ---------- Récupération sur un autre PC ----------
  /** Retrouve des sauvegardes sur une clé, un disque ou un chemin réseau, et les relie à cette installation. */
  async function openRecover() {
    let kind = 'usb';
    let where = '';
    let scan = null; // { dest, users, denied }
    let sel = null;
    let msg = '';
    let busy = false;
    let typedCode = '';
    let drives = [];
    api.listDrivesQuick().then((q) => { drives = q; if ($('#recover-dlg')) draw(); }).catch(() => {});
    const close = () => { const o = $('#recover-ov'); if (o) o.remove(); };
    const when = (ms) => (ms ? new Date(ms).toLocaleString(I18N.locale, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
    const scanNow = async () => {
      msg = ''; scan = null; sel = null; busy = true; draw();
      const r = await api.recoverScan(where);
      busy = false;
      if (r.error) msg = r.error; else { scan = r; if (r.users.length === 1 && !r.users[0].denied) sel = r.users[0]; }
      draw();
    };
    const draw = () => {
      const host = $('#recover-ov');
      const ov = host || h('div', { class: 'overlay', id: 'recover-ov', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Récupération sur un autre PC') });
      const input = h('div', { style: 'display:flex;gap:8px;margin:6px 0' },
        h('input', { type: 'text', id: 'recover-path', value: where, placeholder: kind === 'usb' ? 'E:\\' : '\\\\serveur\\partage\\Sauvegardes', spellcheck: 'false', style: 'flex:1;padding:7px 9px;border:1px solid #b9c2d3;border-radius:8px;font:inherit', oninput: (e) => { where = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') scanNow(); } }),
        h('button', { type: 'button', class: 'btn', onclick: async () => { const p = await api.pickFolder({ title: t('Choisir le dossier réseau') }); if (p) { where = p; draw(); } } }, t('Parcourir…')),
        h('button', { type: 'button', class: 'btn primary', disabled: busy, onclick: scanNow }, t('Rechercher')));
      const rows = scan ? (scan.users.length ? scan.users.map((u) => h('div', { class: 'row' + (sel && sel.user === u.user ? ' on' : ''), role: 'radio', tabindex: 0, 'aria-checked': String(!!sel && sel.user === u.user), onclick: () => { sel = u; draw(); } },
        h('b', {}, (u.needsCode ? '🔒 ' : '') + u.user), h('span', { class: 'p' }, `${u.owner && u.owner.host ? u.owner.host + ' · ' : ''}${tn(u.snapshots, '{n} sauvegarde', '{n} sauvegardes')}`), h('small', {}, t('Dernière : {t}', { t: when(u.latest) }))))
        : [h('div', { class: 'warn' }, scan.denied ? t('Accès refusé : ces sauvegardes appartiennent à une autre installation de Windows.') : t('Aucune sauvegarde Backin-Time trouvée ici.'))]) : [];
      const take = scan && scan.denied ? [h('button', { type: 'button', class: 'btn', onclick: async () => { msg = t('Reprise des droits en cours…'); draw(); const r = await api.recoverTake({ path: scan.dest }); if (r.error) { msg = r.error; draw(); } else scanNow(); } }, t('Reprendre les droits (administrateur)…'))] : [];
      const needCode = sel && sel.needsCode;
      const go = h('button', { type: 'button', class: 'btn primary', disabled: !sel || busy, onclick: async () => {
        const code = typedCode;
        busy = true; msg = ''; draw();
        const r = await api.recoverOpen({ path: scan.dest, user: sel.user, kind, code });
        busy = false;
        if (r && r.error) { msg = r.error; draw(); return; }
        S.cfg = (await api.getState()).config;
        if (!S.rootOk()) S.root = enabledSources()[0].id;
        close();
        $('#modal-host').replaceChildren();
        await refreshSnaps();
        toast(t('Sauvegardes de « {user} » connectées. Remontez dans le temps pour restaurer : vos fichiers seront remis dans votre dossier utilisateur actuel.', { user: sel.user }));
      } }, t('Utiliser ces sauvegardes'));
      const dlg = h('div', { class: 'dlg', id: 'recover-dlg', style: 'width:620px' },
        h('h2', {}, t('Récupération sur un autre PC')),
        h('p', {}, t('PC remplacé, formaté ou nouvelle session Windows : branchez la clé ou le disque de sauvegarde (ou indiquez le chemin réseau) pour retrouver vos fichiers. Vos dossiers sont remis dans le profil de la session actuelle.')),
        h('div', { style: 'display:flex;gap:8px' },
          h('button', { type: 'button', class: 'btn' + (kind === 'usb' ? ' primary' : ''), onclick: () => { kind = 'usb'; scan = null; sel = null; draw(); } }, t('Clé USB ou disque externe')),
          h('button', { type: 'button', class: 'btn' + (kind === 'net' ? ' primary' : ''), onclick: () => { kind = 'net'; scan = null; sel = null; draw(); } }, t('Chemin réseau'))),
        ...(kind === 'usb' && drives.length ? [h('div', { style: 'display:flex;gap:6px;margin-top:6px;flex-wrap:wrap' }, ...drives.map((d) => h('button', { type: 'button', class: 'btn', onclick: () => { where = d.path; scanNow(); } }, d.letter)))] : []),
        input,
        ...rows, ...take,
        ...(needCode ? [h('div', { style: 'margin:8px 0 2px' }, t('Ces sauvegardes sont protégées par un code de réplication :')), h('input', { type: 'password', id: 'recover-code', value: typedCode, oninput: (e) => { typedCode = e.target.value; }, autocomplete: 'off', placeholder: t('Code de réplication'), style: 'padding:7px 9px;border:1px solid #b9c2d3;border-radius:8px;font:inherit;width:260px' })] : []),
        msg ? h('div', { class: 'warn', role: 'alert', style: 'margin-top:8px' }, msg) : null,
        h('div', { class: 'foot' }, h('button', { type: 'button', class: 'btn', onclick: close }, t('Annuler')), go));
      ov.replaceChildren(dlg);
      if (!host) $('#modal-host').append(ov);
    };
    draw();
  }

  // ---------- Purge ----------
  async function openPurge(policy) {
    const close = () => ov.remove();
    const body = h('div', { class: 'dlg', style: 'width:520px' }, h('h2', {}, t('Nettoyer les anciennes sauvegardes')), h('p', {}, t('Calcul en cours…')));
    const ov = h('div', { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Nettoyage des sauvegardes') }, body);
    $('#modal-host').append(ov);
    const r = await api.purgePreview(policy);
    const foot = (...b) => h('div', { class: 'foot' }, ...b);
    const btnClose = (label) => h('button', { type: 'button', class: 'btn', onclick: close }, label);
    if (r.error) return body.replaceChildren(h('h2', {}, t('Nettoyage impossible')), h('p', {}, r.error), foot(btnClose(t('Fermer'))));
    if (!r.deleted.length) {
      return body.replaceChildren(h('h2', {}, t('Rien à nettoyer')), h('p', {}, t('Les {n} sauvegardes respectent la politique choisie. Backin-Time utilise {size}.', { n: r.kept, size: fmtSize(r.usedBytes) })), foot(btnClose(t('Fermer'))));
    }
    const times = r.deleted.map((d) => d.time);
    const go = h('button', { type: 'button', class: 'btn danger', onclick: async () => {
      go.disabled = true;
      go.textContent = t('Suppression…');
      const res = await api.purgeRun(policy);
      close();
      if (res.error) toast(res.error, true);
      else toast(t('Nettoyage terminé : {x}, {size} libérés.', { x: tn(res.deleted.length, '{n} sauvegarde supprimée', '{n} sauvegardes supprimées'), size: fmtSize(res.freedBytes) }));
      await refreshSnaps();
      const el = $('#space-info');
      if (el) el.textContent = t('Espace mis à jour.');
    } }, t('Supprimer définitivement'));
    body.replaceChildren(
      h('h2', {}, t('Nettoyer les anciennes sauvegardes')),
      h('p', {}, t('{x} définitivement (du {from} au {to}). {size} seront libérés et {y}.', { x: tn(r.deleted.length, '{n} sauvegarde sera supprimée', '{n} sauvegardes seront supprimées'), from: fullDate(Math.min(...times)), to: fullDate(Math.max(...times)), size: fmtSize(r.freedBytes), y: tn(r.kept, '{n} sauvegarde restera', '{n} sauvegardes resteront') })),
      h('p', {}, t('Cette action est irréversible : les fichiers qui n’existent que dans ces sauvegardes ne pourront plus être restaurés.')),
      foot(btnClose(t('Annuler')), go)
    );
  }
  S.rootOk = () => enabledSources().some((s) => s.id === S.root);




  // ---------- Sons (synthétisés, aucun fichier) ----------
  let actx = null;
  function sfx(kind) {
    if (S.cfg && S.cfg.sounds === false) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      const t = actx.currentTime;
      const tone = (f0, f1, dur, vol, type = 'sine', at = 0) => {
        const o = actx.createOscillator();
        const g = actx.createGain();
        o.type = type;
        o.frequency.setValueAtTime(f0, t + at);
        o.frequency.exponentialRampToValueAtTime(f1, t + at + dur);
        g.gain.setValueAtTime(0.0001, t + at);
        g.gain.exponentialRampToValueAtTime(vol, t + at + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0001, t + at + dur);
        o.connect(g).connect(actx.destination);
        o.start(t + at);
        o.stop(t + at + dur + 0.02);
      };
      if (kind === 'click') tone(1500, 700, 0.045, 0.06, 'triangle');
      else if (kind === 'ok') { tone(660, 660, 0.12, 0.07, 'sine'); tone(990, 990, 0.18, 0.07, 'sine', 0.1); }
      else if (kind === 'error') tone(300, 200, 0.2, 0.08, 'square');
    } catch {
      /* audio indisponible : sans importance */
    }
  }
  // Clic sur un bouton, une tuile ou une ligne cliquable : petit « tic », comme une application classique.
  document.addEventListener('click', (e) => {
    const el = e.target.closest && e.target.closest('button, [role="button"], [role="radio"], .tile, .row, .pill, .btn, select');
    if (el && !el.disabled) sfx('click');
  }, true);

  // ---------- Disque chiffré (BitLocker) ----------
  /**
   * Invite l'utilisateur à déverrouiller son disque dans Windows (code PIN, mot de passe ou clé de
   * récupération), puis à cliquer sur OK. Backin-Time ne voit jamais ces codes.
   */
  function openUnlock(drive, onUnlocked) {
    const close = () => ov.remove();
    const msg = h('div', { class: 'warn', hidden: true, role: 'alert' });
    const ok = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
      ok.disabled = true;
      msg.hidden = true;
      const list = await api.listDrives();
      const d = list.find((x) => x.letter === drive.letter);
      ok.disabled = false;
      if (d && !d.locked) { close(); onUnlocked && onUnlocked(d); return; }
      msg.hidden = false;
      msg.textContent = d ? t('Le lecteur {L} est toujours verrouillé. Saisissez votre code dans la fenêtre Windows (cliquez sur « Ouvrir la fenêtre de déverrouillage » si elle n’est plus visible), puis cliquez sur OK.', { L: drive.letter }) : t('Le lecteur {L} n’est plus détecté. Vérifiez qu’il est branché.', { L: drive.letter });
    } }, 'OK');
    const ov = h('div', { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Disque verrouillé') },
      h('div', { class: 'dlg', style: 'width:560px' },
        h('h2', {}, '🔒 ' + t('Le lecteur {L} est verrouillé', { L: drive.letter })),
        h('p', {}, t('Ce disque est protégé par BitLocker. Pour y accéder :')),
        h('ol', { style: 'margin:0 0 10px 20px;line-height:1.55' },
          h('li', {}, t('Cliquez sur « Ouvrir la fenêtre de déverrouillage ».')),
          h('li', {}, t('Dans la fenêtre Windows, saisissez votre code PIN ou votre mot de passe. Si vous les avez perdus, choisissez « Plus d’options » puis « Entrer la clé de récupération ».')),
          h('li', {}, t('Quand le disque est déverrouillé, revenez ici et cliquez sur OK.'))),
        h('p', { style: 'font-size:12px;color:#666' }, t('Le code est saisi uniquement dans Windows : Backin-Time ne le voit pas et ne l’enregistre pas.')),
        h('button', { type: 'button', class: 'btn', onclick: async () => { const r = await api.unlockDrive(drive.letter); if (r && r.error) { msg.hidden = false; msg.textContent = r.error; } } }, t('Ouvrir la fenêtre de déverrouillage')),
        msg,
        h('div', { class: 'foot' }, h('button', { type: 'button', class: 'btn', onclick: close }, t('Annuler')), ok)));
    $('#modal-host').append(ov);
    api.unlockDrive(drive.letter); // ouvre directement l'invite Windows
  }

  // ---------- Décors (fonds d'écran) ----------
  const builtinUrl = (file) => `url("../../assets/skins/${file}")`;
  async function applySkin(list) {
    const info = list || (await api.skins());
    S.skinInfo = info;
    let cur = info.skins.find((x) => x.id === info.current) || info.skins.find((x) => x.id === 'aurore') || info.skins[0];
    const bg = $('#bg');
    if (cur && cur.custom) {
      try { bg.style.backgroundImage = `url("${await api.skinImage(cur.id)}")`; } catch { cur = info.skins[0]; }
    }
    if (cur && !cur.custom) bg.style.backgroundImage = builtinUrl(cur.file);
    bg.style.setProperty('--dim', String((info.dim || 0) / 100));
  }

  async function openSkins() {
    let info = await api.skins();
    const close = () => ov.remove();
    const grid = h('div', { class: 'skin-grid' });
    const dimVal = h('b', {}, `${info.dim || 0} %`);
    const pick = async (sk) => {
      const r = await api.skinSet(sk.id);
      if (r && r.error) return toast(r.error, true);
      info = await api.skins();
      await applySkin(info);
      draw();
    };
    const draw = () => {
      const tiles = info.skins.map((sk) => {
        const img = h('div', { class: 'thumb' });
        if (sk.custom) api.skinThumb(sk.id).then((u) => { if (u) img.style.backgroundImage = `url("${u}")`; });
        else img.style.backgroundImage = `url("../../assets/skins/thumbs/${sk.id}.jpg")`;
        return h('div', { class: 'tile' + (sk.id === info.current ? ' on' : ''), role: 'button', tabindex: 0, 'aria-label': t('Décor') + ' ' + t(sk.label), onclick: () => pick(sk), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(sk); } } },
          img, h('span', {}, t(sk.label)),
          sk.custom ? h('button', { type: 'button', class: 'del', title: t('Supprimer cette image'), 'aria-label': t('Supprimer cette image') + ' ' + sk.label, onclick: async (e) => {
            e.stopPropagation();
            const r = await api.skinRemove(sk.id);
            if (r && r.error) return toast(r.error, true);
            info = await api.skins();
            await applySkin(info);
            draw();
          } }, '✕') : null);
      });
      tiles.push(h('div', { class: 'tile add', role: 'button', tabindex: 0, onclick: addOwn, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); addOwn(); } } }, h('div', { class: 'thumb plus' }, '+'), h('span', {}, t('Mon image…'))));
      grid.replaceChildren(...tiles);
    };
    const addOwn = async () => {
      const r = await api.skinAdd();
      if (r.canceled) return;
      if (r.error) return toast(r.error, true);
      info = await api.skins();
      await applySkin(info);
      draw();
    };
    const dim = h('input', { type: 'range', min: 0, max: 70, step: 5, value: info.dim || 0, 'aria-label': t('Assombrir le fond'), oninput: (e) => { dimVal.textContent = `${e.target.value} %`; $('#bg').style.setProperty('--dim', String(e.target.value / 100)); }, onchange: async (e) => { await api.saveConfig({ skinDim: Number(e.target.value) }); } });
    const ov = h('div', { class: 'overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('Choisir le décor'), onclick: (e) => { if (e.target === ov) close(); } },
      h('div', { class: 'dlg', style: 'width:760px' },
        h('h2', {}, t('Décor')),
        h('p', {}, t('Choisissez un fond d’écran, ou ajoutez votre propre image (JPG, PNG ou BMP, au moins 800 × 450 px). Elle est copiée dans l’application : le fichier d’origine peut être déplacé.')),
        grid,
        h('label', { class: 'chk', style: 'display:flex;align-items:center;gap:10px;margin-top:10px' }, t('Assombrir le fond') + ' ', dim, dimVal),
        h('div', { class: 'foot' }, h('button', { type: 'button', class: 'btn primary', onclick: close }, t('Terminer')))));
    $('#modal-host').append(ov);
    draw();
  }

  // ---------- Langue ----------
  /** Applique les textes fixes de la page (data-i18n, data-i18n-label, data-i18n-title) et le drapeau courant. */
  function applyStaticI18n() {
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-label]').forEach((el) => { const v = t(el.dataset.i18nLabel); el.setAttribute('aria-label', v); if (!el.dataset.i18nTitle) el.title = v; });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); });
    const cur = I18N.LANGS.find((l) => l.id === I18N.lang);
    if (cur) $('#cur-flag').style.background = cur.flag;
  }
  function closeLang() { const p = $('#lang-pop'); if (p) p.remove(); $('#btn-lang').classList.remove('on'); }
  function toggleLang() {
    if ($('#lang-pop')) return closeLang();
    $('#btn-lang').classList.add('on');
    const pop = h('div', { id: 'lang-pop', role: 'menu', 'aria-label': t('Langue') }, h('div', { class: 'h' }, t('Langue')),
      I18N.LANGS.map((l) => h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(l.id === I18N.lang), class: l.id === I18N.lang ? 'on' : '', onclick: () => setLanguage(l.id) }, h('span', { class: 'fl', style: 'background:' + l.flag }), l.name)));
    $('#stage').append(pop);
  }
  async function setLanguage(id) {
    closeLang();
    I18N.set(id);
    S.cfg.lang = id;
    initFormats();
    applyStaticI18n();
    api.saveConfig({ lang: id }).catch(() => {});
    // On reconstruit les fenêtres : leurs textes sont fixés à la création.
    for (const [, w] of S.wins) w.el.remove();
    S.wins.clear();
    if (S.cfg.sources && S.rootOk && S.rootOk()) { ensureWindows(); applyStack(); renderTimeline(); renderBar(); renderStatus(); await reloadFront(); }
  }

  // ---------- Démarrage ----------
  async function boot() {
    fit();
    const st = await api.getState();
    S.cfg = st.config; S.user = st.user;
    I18N.set(S.cfg.lang || I18N.detect()); initFormats(); applyStaticI18n();
    S.online = st.online;
    S.locked = !!st.locked;
    S.running = st.running;
    await applySkin();

    $('#btn-close').onclick = () => api.close();
    $('#btn-older').onclick = () => setPos(S.pos + 1);
    $('#btn-newer').onclick = () => setPos(S.pos - 1);
    $('#btn-cancel').onclick = () => { clearSel(); setPos(0); };
    $('#btn-restore').onclick = () => doRestore('original');
    $('#btn-backup').onclick = () => backupNow();
    $('#btn-settings').onclick = () => openSetup(false);
    $('#btn-skins').onclick = () => openSkins();
    $('#btn-lang').onclick = (e) => { e.stopPropagation(); toggleLang(); };
    document.addEventListener('click', (e) => { if (!e.target.closest('#lang-pop') && !e.target.closest('#btn-lang')) closeLang(); });

    // Molette vers l'avant (deltaY < 0) = remonter dans le temps.
    // Molette de souris : un cran = un pas. Pavé tactile : le défilement est continu et prolongé par
    // l'inertie ; on accumule jusqu'à un seuil (réglable), puis on verrouille jusqu'à la fin du geste.
    document.addEventListener('wheel', (e) => {
      const scrollable = e.target.closest && e.target.closest('.files');
      if (document.querySelector('.overlay') || (scrollable && scrollable.scrollHeight > scrollable.clientHeight + 4 && e.target.closest('.win.front'))) return;
      mainStepper(e);
    }, { passive: true });
    // Zone de test des réglages : mêmes règles que le défilement réel.
    $('#modal-host').addEventListener('wheel', (e) => {
      if (e.target.closest && e.target.closest('#wheel-test') && S.testStepper) { e.preventDefault(); S.testStepper(e); }
    }, { passive: false });
    document.addEventListener('keydown', (e) => {
      if (document.querySelector('.overlay') || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.key === 'ArrowUp') { e.preventDefault(); setPos(S.pos + 1); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setPos(S.pos - 1); }
      else if (e.key === 'Escape') { closeMenu(); clearSel(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        const w = S.wins.get(S.pos);
        if (w) { S.sel = new Map(w.entries.map((x) => [x.rel, x])); redrawFront(); renderBar(); }
      }
    });
    api.onEvent(onEvent);

    if (!st.configured) {
      ensureWindows(); applyStack(); renderTimeline(); renderBar(); renderStatus();
      openSetup(true);
      return;
    }
    if (!S.rootOk()) S.root = enabledSources()[0].id;
    await refreshSnaps();
  }
  boot().catch((e) => { console.error(e); document.body.append(h('pre', { style: 'position:fixed;top:40px;left:20px;color:#f88;z-index:999' }, String(e && e.stack || e))); });
})();
