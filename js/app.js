import { db, uid } from './db.js';
import { h, blobUrl, revokeAll, showBusy, hideBusy, toast, dialog, confirmDialog, askText, actionSheet, pickFiles, LABEL_SUGGESTIONS } from './ui.js';
import { fileToCanvas, detectCorners, warpAndEnhance, makeThumb, canvasToBlob, pdfToCanvases, fullCorners } from './imaging.js';
import { openCropper } from './cropper.js';
import { openViewer, DEFAULT_VIEW } from './viewer.js';
import { makeBackup, downloadBlob, restoreBackup } from './backup.js';
import { applyLayout } from './systems.js';
import { readTitleAndComposer } from './ocr.js';
import { loadImage, warpColor } from './imaging.js';
import { startGestures, recordCalibration } from './gestures.js';

const app = document.getElementById('app');
let viewer = null;
const NEW_TITLE = 'Nieuw stuk';
const readingIds = new Set();

// ---------- titel en componist van de scan lezen ----------
// Draait op de achtergrond, zodat je intussen door kunt scannen.
async function autoFill(piece, pageCanvas, stopAt) {
  readingIds.add(piece.id);
  document.dispatchEvent(new CustomEvent('piece-reading', { detail: { id: piece.id } }));
  let found = {};
  try {
    found = await readTitleAndComposer(pageCanvas, { stopAt });
  } catch (e) {
    console.warn(e);
  }
  readingIds.delete(piece.id);
  const fresh = await db.getPiece(piece.id);
  if (!fresh) return;
  const patch = {};
  // alleen invullen als je zelf nog niets hebt ingevuld
  if (fresh.untitled && found.title) { patch.title = found.title; patch.untitled = false; patch.suggested = true; }
  if (!fresh.composer && found.composer) { patch.composer = found.composer; patch.suggested = true; }
  if (Object.keys(patch).length) {
    Object.assign(fresh, patch);
    await db.putPiece(fresh);
    Object.assign(piece, patch); // het stuk dat nog in een scan-reeks open staat ook bijwerken
  }
  document.dispatchEvent(new CustomEvent('piece-autofill', { detail: { id: piece.id, patch, found } }));
}

// ---------- instellingen ----------
async function getViewSettings() {
  const v = { ...DEFAULT_VIEW, ...((await db.getSetting('view')) || {}) };
  // het mond-gebaar bestaat niet meer: wie dat had, krijgt "opzij kijken"
  if (v.gestures !== 'off' && v.gestures !== 'turn') v.gestures = 'turn';
  return v;
}
async function saveViewSettings(patch) {
  await db.setSetting('view', { ...(await getViewSettings()), ...patch });
}

// ---------- navigatie ----------
function go(hash) { location.hash = hash; }
window.addEventListener('hashchange', route);

let pieceListener = null;
function setPieceListener(fn) {
  if (pieceListener) {
    document.removeEventListener('piece-autofill', pieceListener);
    document.removeEventListener('piece-reading', pieceListener);
  }
  pieceListener = fn;
  if (fn) {
    document.addEventListener('piece-autofill', fn);
    document.addEventListener('piece-reading', fn);
  }
}

async function route() {
  setPieceListener(null);
  const [, view, id, extra] = (location.hash || '#/').split('/');
  if (viewer && view !== 'play') { const v = viewer; viewer = null; v.exit(); }
  revokeAll();
  try {
    if (view === 'piece' && id) await pieceView(id);
    else if (view === 'play' && id) await playView(id, extra);
    else if (view === 'settings') await settingsView();
    else await libraryView();
  } catch (e) {
    console.error(e);
    app.replaceChildren(h('div', { class: 'page' }, h('p', { class: 'error' }, 'Er ging iets mis: ' + e.message), h('button', { class: 'btn', onclick: () => go('#/') }, 'Naar overzicht')));
  }
}

function topbar(title, { back, right } = {}) {
  return h('header', { class: 'topbar' },
    back ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Terug', onclick: () => go(back) }, '←') : h('span', { class: 'logo' }, '𝄞'),
    h('h1', null, title),
    right || h('span'));
}

// ---------- overzicht ----------
// Twee tabbladen: stukken die je al kunt, en stukken die je nog aan het leren bent
export const TABS = {
  known: { name: 'Repertoire', icon: '🎼', empty: 'Nog geen stukken in je repertoire. Open een stuk en zet het op "Repertoire" zodra je het beheerst.' },
  learning: { name: 'In studie', icon: '📖', empty: 'Geen stukken in studie. Tik op "+ Nieuw stuk" om er een toe te voegen.' },
};
export const statusOf = (p) => p.status || ((p.labels || []).includes('Kan ik spelen') ? 'known' : 'learning');
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* niet erg */ } };

let libState = { q: '', label: null, sort: 'recent', tab: lsGet('bm-tab') === 'known' ? 'known' : 'learning' };

async function libraryView() {
  const pieces = await db.getPieces();
  const allLabels = [...new Set(pieces.flatMap((p) => p.labels || []))].sort((a, b) => a.localeCompare(b, 'nl'));
  if (libState.label && !allLabels.includes(libState.label)) libState.label = null;

  const list = h('div', { class: 'piece-list' });
  const thumbCache = new Map();

  async function renderList() {
    const q = libState.q.toLowerCase();
    // bij zoeken door beide tabbladen heen zoeken
    let shown = pieces.filter((p) =>
      (q || statusOf(p) === libState.tab) &&
      (!libState.label || (p.labels || []).includes(libState.label)) &&
      (!q || p.title.toLowerCase().includes(q) || (p.composer || '').toLowerCase().includes(q)));
    shown.sort(libState.sort === 'az'
      ? (a, b) => a.title.localeCompare(b.title, 'nl')
      : (a, b) => (b.lastOpened || b.updatedAt || 0) - (a.lastOpened || a.updatedAt || 0));
    if (!pieces.length) {
      list.replaceChildren(h('div', { class: 'empty' },
        h('div', { class: 'empty-icon' }, '🎹'),
        h('p', null, 'Nog geen bladmuziek.'),
        h('p', { class: 'muted' }, 'Tik op "+ Nieuw stuk" en fotografeer je eerste bladzijde.')));
      return;
    }
    if (!shown.length) {
      list.replaceChildren(h('p', { class: 'muted center' }, q || libState.label ? 'Niets gevonden.' : TABS[libState.tab].empty));
      return;
    }
    list.replaceChildren(...shown.map((p) => {
      const img = h('img', { class: 'piece-thumb', alt: '' });
      const card = h('button', { class: 'piece-card', type: 'button', onclick: () => go('#/piece/' + p.id) },
        h('div', { class: 'thumb-wrap' }, img),
        h('div', { class: 'piece-info' },
          h('div', { class: 'piece-title' }, p.title),
          p.composer ? h('div', { class: 'piece-composer' }, p.composer) : null,
          h('div', { class: 'piece-meta' }, `${p.pageIds.length} ${p.pageIds.length === 1 ? 'bladzijde' : 'bladzijden'}`
            + (libState.q ? ` · ${TABS[statusOf(p)].name}` : '')),
          (p.labels || []).length ? h('div', { class: 'chips small' }, p.labels.map((l) => h('span', { class: 'chip' }, l))) : null),
        p.pageIds.length ? h('span', { class: 'play-mini', role: 'button', 'aria-label': 'Spelen', onclick: (e) => { e.stopPropagation(); go('#/play/' + p.id); } }, '▶') : null);
      if (p.cover instanceof Blob) {
        img.src = blobUrl(p.cover);
        img.classList.add('cover');
      } else if (p.pageIds[0]) {
        const cached = thumbCache.get(p.pageIds[0]);
        if (cached) img.src = cached;
        else db.getPage(p.pageIds[0]).then((pg) => { if (pg?.thumb) { const u = blobUrl(pg.thumb); thumbCache.set(p.pageIds[0], u); img.src = u; } });
      }
      return card;
    }));
  }

  const search = h('input', { class: 'input search', type: 'search', placeholder: 'Zoeken…', value: libState.q });
  search.addEventListener('input', () => { libState.q = search.value; renderList(); });

  const chips = h('div', { class: 'chips filter' });
  function renderChips() {
    chips.replaceChildren(
      h('button', { class: 'chip' + (!libState.label ? ' on' : ''), type: 'button', onclick: () => { libState.label = null; renderChips(); renderList(); } }, 'Alles'),
      ...allLabels.map((l) => h('button', { class: 'chip' + (libState.label === l ? ' on' : ''), type: 'button', onclick: () => { libState.label = libState.label === l ? null : l; renderChips(); renderList(); } }, l)));
  }
  renderChips();

  const sortSel = h('select', { class: 'select' },
    h('option', { value: 'recent' }, 'Laatst gebruikt'),
    h('option', { value: 'az' }, 'A – Z'));
  sortSel.value = libState.sort;
  sortSel.addEventListener('change', () => { libState.sort = sortSel.value; renderList(); });

  // tabbladen
  const tabBar = h('div', { class: 'tabs', role: 'tablist' });
  function renderTabs() {
    tabBar.replaceChildren(...['known', 'learning'].map((key) => {
      const n = pieces.filter((p) => statusOf(p) === key).length;
      return h('button', { class: 'tab' + (libState.tab === key ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': String(libState.tab === key),
        onclick: () => { libState.tab = key; lsSet('bm-tab', key); renderTabs(); renderList(); } },
        h('span', { class: 'tab-icon' }, TABS[key].icon), h('span', null, TABS[key].name), h('span', { class: 'tab-count' }, String(n)));
    }));
  }
  renderTabs();

  app.replaceChildren(
    topbar('Bladmuziek', { right: h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Instellingen', onclick: () => go('#/settings') }, '⚙') }),
    h('main', { class: 'page' },
      tabBar,
      h('div', { class: 'toolbar' }, search, sortSel),
      allLabels.length ? chips : null,
      list),
    h('button', { class: 'fab', type: 'button', onclick: newPiece }, '+ Nieuw stuk'));
  await renderList();
}

async function newPiece() {
  const how = await dialog({
    title: 'Nieuw stuk',
    body: 'Begin met de eerste bladzijde. Titel en componist lees ik dan zelf van de scan; jij controleert ze daarna.',
    buttons: [
      { label: '📷 Foto maken', value: 'camera', primary: true },
      { label: '🖼 Uit galerij', value: 'gallery' },
      { label: '📄 PDF', value: 'pdf' },
      { label: '✏ Zelf titel typen', value: 'type' },
      { label: 'Annuleren', value: null },
    ],
  });
  if (!how) return;
  // een nieuw stuk komt in het tabblad dat je open hebt
  const p = { id: uid(), title: NEW_TITLE, untitled: true, composer: '', labels: [], pageIds: [], createdAt: Date.now(), status: libState.tab };
  if (how === 'type') {
    const title = await askText('Titel', { placeholder: 'bijv. Mondscheinsonate deel 1', okLabel: 'Aanmaken' });
    if (!title) return;
    Object.assign(p, { title, untitled: false });
    await db.putPiece(p);
    return go('#/piece/' + p.id);
  }
  await db.putPiece(p);
  history.replaceState(null, '', '#/piece/' + p.id);
  if (how === 'camera') await addFromCamera(p);
  else if (how === 'gallery') await addFromGallery(p);
  else await addFromPdf(p);
  // niets gescand? dan het lege stuk weer weghalen
  const fresh = await db.getPiece(p.id);
  if (fresh && !fresh.pageIds.length && fresh.untitled) { await db.deletePiece(p.id); return go('#/'); }
  route();
}

// ---------- één stuk ----------
async function pieceView(id) {
  const piece = await db.getPiece(id);
  if (!piece) return go('#/');
  const pages = await db.getPagesFor(piece);
  const allPieces = await db.getPieces();
  const knownLabels = [...new Set([...LABEL_SUGGESTIONS, ...allPieces.flatMap((p) => p.labels || [])])];

  const save = () => db.putPiece(piece);

  const titleIn = h('input', { class: 'input big', type: 'text', value: piece.untitled ? '' : piece.title, placeholder: 'Titel', 'aria-label': 'Titel' });
  titleIn.addEventListener('change', async () => {
    const t = titleIn.value.trim();
    if (t) { piece.title = t; piece.untitled = false; }
    titleIn.value = piece.untitled ? '' : piece.title;
    await save();
  });
  const compIn = h('input', { class: 'input', type: 'text', value: piece.composer || '', placeholder: 'Componist', 'aria-label': 'Componist' });
  compIn.addEventListener('change', async () => { piece.composer = compIn.value.trim(); await save(); });

  // Melding: titel/componist gelezen van de scan → even controleren
  const notice = h('div', { class: 'notice', hidden: true });
  function showSuggested() {
    titleIn.classList.toggle('suggested', !!piece.suggested);
    compIn.classList.toggle('suggested', !!piece.suggested);
    if (piece.suggested) {
      notice.hidden = false;
      notice.replaceChildren(
        h('span', null, '✨ Gelezen van de scan. Klopt het? Pas het gerust aan.'),
        h('button', { class: 'btn small', type: 'button', onclick: async () => { piece.suggested = false; await save(); showSuggested(); } }, '✓ Klopt'));
    } else if (!readingIds.has(piece.id)) notice.hidden = true;
  }
  function showReading() {
    notice.hidden = false;
    notice.replaceChildren(h('span', { class: 'spinner small' }), h('span', null, 'Titel en componist lezen van de scan…'));
  }
  for (const el of [titleIn, compIn]) el.addEventListener('input', () => { if (piece.suggested) { piece.suggested = false; save(); showSuggested(); } });
  setPieceListener((e) => {
    if (e.detail.id !== piece.id) return;
    if (e.type === 'piece-reading') return showReading();
    Object.assign(piece, e.detail.patch);
    if (e.detail.patch.title && document.activeElement !== titleIn) titleIn.value = piece.title;
    if (e.detail.patch.composer && document.activeElement !== compIn) compIn.value = piece.composer;
    if (!Object.keys(e.detail.patch).length) {
      notice.hidden = false;
      notice.replaceChildren(h('span', null, 'Geen titel gevonden op de scan. Typ hem hierboven in.'));
      setTimeout(() => showSuggested(), 5000);
    } else showSuggested();
    app.querySelector('.topbar h1').textContent = piece.title;
  });
  showSuggested();
  if (readingIds.has(piece.id)) showReading();

  const readBtn = pages.length ? h('button', { class: 'btn link small', type: 'button', onclick: async () => {
    showBusy('Titel lezen van bladzijde 1…');
    try {
      const im = await loadImage(pages[0].blob);
      const found = await readTitleAndComposer(im, { stopAt: pages[0].firstStaff });
      if (!found.title && !found.composer) { toast('Geen titel of componist gevonden'); return; }
      if (found.title) { piece.title = found.title; piece.untitled = false; titleIn.value = found.title; }
      if (found.composer) { piece.composer = found.composer; compIn.value = found.composer; }
      piece.suggested = true;
      await save();
      showSuggested();
      app.querySelector('.topbar h1').textContent = piece.title;
    } catch (e) { toast(e.message, 4000); } finally { hideBusy(); }
  } }, '🔍 Lees titel van de scan') : null;

  const labels = h('div', { class: 'chips' });
  function renderLabels() {
    labels.replaceChildren(
      ...(piece.labels || []).map((l) => h('span', { class: 'chip on' }, l,
        h('button', { class: 'chip-x', type: 'button', 'aria-label': 'Label weghalen', onclick: async () => { piece.labels = piece.labels.filter((x) => x !== l); await save(); renderLabels(); } }, '×'))),
      h('button', { class: 'chip add', type: 'button', onclick: async () => {
        const l = await askText('Label toevoegen', { suggestions: knownLabels.filter((k) => !(piece.labels || []).includes(k)), placeholder: 'bijv. Aan het oefenen' });
        if (l && !(piece.labels || []).includes(l)) { piece.labels = [...(piece.labels || []), l]; await save(); renderLabels(); }
      } }, '+ label'));
  }
  renderLabels();

  const grid = h('div', { class: 'page-grid' });
  grid.replaceChildren(...pages.map((pg, i) => h('button', { class: 'page-tile', type: 'button', onclick: () => pageActions(piece, pages, i) },
    h('img', { src: blobUrl(pg.thumb || pg.blob), alt: `Bladzijde ${i + 1}`, loading: 'lazy' }),
    h('span', { class: 'page-num' }, String(i + 1)))));

  app.replaceChildren(
    topbar(piece.title, { back: '#/' }),
    h('main', { class: 'page' },
      h('section', { class: 'card' }, notice, titleIn, compIn, readBtn, statusRow(piece), h('div', { class: 'label-row' }, labels), coverRow(piece)),
      h('button', { class: 'btn primary play-big', type: 'button', disabled: !pages.length, onclick: () => go('#/play/' + piece.id + (piece.lastPosition?.page ? '/' + piece.lastPosition.page : '')) },
        pages.length ? (piece.lastPosition?.page ? `▶ Spelen (verder op blz. ${piece.lastPosition.page + 1})` : '▶ Spelen') : 'Voeg eerst bladzijden toe'),
      pages.length && piece.lastPosition?.page ? h('button', { class: 'btn link', type: 'button', onclick: () => go('#/play/' + piece.id + '/0') }, 'Vanaf het begin') : null,
      h('h2', { class: 'section-title' }, `Bladzijden (${pages.length})`),
      pages.length ? grid : h('p', { class: 'muted' }, 'Fotografeer de bladzijden in de juiste volgorde. Je kunt ze later nog verschuiven.'),
      h('div', { class: 'add-row' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => addFromCamera(piece) }, '📷 Foto maken'),
        h('button', { class: 'btn', type: 'button', onclick: () => addFromGallery(piece) }, '🖼 Uit galerij'),
        h('button', { class: 'btn', type: 'button', onclick: () => addFromPdf(piece) }, '📄 PDF')),
      h('div', { class: 'danger-zone' },
        h('button', { class: 'btn danger-outline', type: 'button', onclick: async () => {
          if (await confirmDialog('Stuk verwijderen?', `"${piece.title}" en alle ${pages.length} bladzijden worden van deze telefoon verwijderd. Dit kan niet ongedaan worden gemaakt.`, 'Verwijderen', true)) {
            await db.deletePiece(piece.id); toast('Verwijderd'); go('#/');
          }
        } }, 'Stuk verwijderen'))));
}

// ---------- Repertoire / In studie ----------
function statusRow(piece) {
  const row = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Tabblad' });
  const render = () => row.replaceChildren(...['known', 'learning'].map((key) =>
    h('button', { class: 'seg' + (statusOf(piece) === key ? ' on' : ''), type: 'button', role: 'radio', 'aria-checked': String(statusOf(piece) === key),
      onclick: async () => {
        if (statusOf(piece) === key) return;
        piece.status = key;
        await db.putPiece(piece);
        render();
        toast(`Verplaatst naar ${TABS[key].name}`);
      } },
    `${TABS[key].icon} ${TABS[key].name}`)));
  render();
  return row;
}

// ---------- voorkant (titelblad) ----------
function coverRow(piece) {
  const has = piece.cover instanceof Blob;
  return h('div', { class: 'cover-row' },
    has ? h('img', { class: 'cover-preview', src: blobUrl(piece.cover), alt: 'Voorkant' }) : h('div', { class: 'cover-preview empty' }, '🎼'),
    h('div', { class: 'cover-info' },
      h('b', null, 'Voorkant'),
      h('small', { class: 'muted' }, has ? 'Dit plaatje zie je in je bibliotheek.' : 'Optioneel: een foto van het titelblad voor je bibliotheek.'),
      h('div', { class: 'cover-buttons' },
        h('button', { class: 'btn small', type: 'button', onclick: () => addCover(piece, 'camera') }, '📷 Foto'),
        h('button', { class: 'btn small', type: 'button', onclick: () => addCover(piece, 'gallery') }, '🖼 Galerij'),
        has ? h('button', { class: 'btn small link', type: 'button', onclick: async () => { delete piece.cover; await db.putPiece(piece); route(); } }, 'Weghalen') : null)));
}

async function addCover(piece, how) {
  const [file] = await pickFiles({ accept: 'image/*', capture: how === 'camera' ? 'environment' : undefined });
  if (!file) return;
  showBusy('Foto openen…');
  const canvas = await fileToCanvas(file);
  hideBusy();
  const res = await openCropper(canvas, { title: 'Hoeken van het titelblad', noEnhance: true });
  if (!res) return;
  showBusy('Voorkant opslaan…');
  try {
    await new Promise((r) => setTimeout(r, 30));
    const out = warpColor(res.canvas, res.corners, 720);
    piece.cover = await canvasToBlob(out, 'image/webp', 0.85);
    await db.putPiece(piece);
    toast('Voorkant opgeslagen');
  } finally { hideBusy(); }
  route();
}

async function pageActions(piece, pages, i) {
  const pg = pages[i];
  const choice = await actionSheet(`Bladzijde ${i + 1}`, [
    { label: '▶ Spelen vanaf hier', value: 'play' },
    pg.original ? { label: '✂ Opnieuw bijsnijden', value: 'crop' } : null,
    i > 0 ? { label: '↑ Naar voren', value: 'up' } : null,
    i < pages.length - 1 ? { label: '↓ Naar achteren', value: 'down' } : null,
    { label: '🗑 Verwijderen', value: 'del', danger: true },
  ].filter(Boolean));
  if (!choice) return;
  if (choice === 'play') return go(`#/play/${piece.id}/${i}`);
  if (choice === 'up' || choice === 'down') {
    const j = choice === 'up' ? i - 1 : i + 1;
    [piece.pageIds[i], piece.pageIds[j]] = [piece.pageIds[j], piece.pageIds[i]];
    await db.putPiece(piece);
    return route();
  }
  if (choice === 'del') {
    if (!(await confirmDialog('Bladzijde verwijderen?', `Bladzijde ${i + 1} wordt verwijderd.`, 'Verwijderen', true))) return;
    piece.pageIds = piece.pageIds.filter((x) => x !== pg.id);
    await db.putPiece(piece);
    await db.deletePage(pg.id);
    return route();
  }
  if (choice === 'crop') {
    showBusy('Foto openen…');
    const canvas = await fileToCanvas(pg.original);
    hideBusy();
    const res = await openCropper(canvas, { corners: pg.corners, enhance: pg.enhance });
    if (!res) return;
    await storePage(piece, res, pg);
    return route();
  }
}

// Bewerkt en bewaart één bladzijde. Bij `existing` wordt die bladzijde vervangen.
async function storePage(piece, { canvas, corners, enhance }, existing) {
  showBusy('Bladzijde bewerken…');
  try {
    await new Promise((r) => setTimeout(r, 30)); // laat de melding eerst tekenen
    const out = warpAndEnhance(canvas, corners, { enhance });
    const pg = existing || { id: uid(), pieceId: piece.id, createdAt: Date.now() };
    pg.blob = await canvasToBlob(out, 'image/webp', 0.82);
    pg.thumb = await canvasToBlob(makeThumb(out), 'image/webp', 0.7);
    pg.original = await canvasToBlob(canvas, 'image/jpeg', 0.85);
    pg.corners = corners;
    pg.enhance = enhance;
    pg.w = out.width; pg.h = out.height;
    applyLayout(pg, out);
    await db.putPage(pg);
    if (!existing) { piece.pageIds.push(pg.id); await db.putPiece(piece); }
    // eerste bladzijde van een nieuw stuk: titel en componist proberen te lezen
    if (piece.untitled && piece.pageIds[0] === pg.id) autoFill(piece, out, pg.firstStaff);
    return pg;
  } finally {
    hideBusy();
  }
}

async function addFromCamera(piece) {
  for (;;) {
    const [file] = await pickFiles({ accept: 'image/*', capture: 'environment' });
    if (!file) break;
    showBusy('Foto openen…');
    const canvas = await fileToCanvas(file);
    hideBusy();
    const res = await openCropper(canvas, { counter: `blz. ${piece.pageIds.length + 1}` });
    if (!res) break;
    await storePage(piece, res);
    const more = await dialog({
      title: `Bladzijde ${piece.pageIds.length} opgeslagen`,
      body: 'Wil je de volgende bladzijde fotograferen?',
      buttons: [{ label: 'Klaar', value: false }, { label: '📷 Volgende', value: true, primary: true }],
    });
    if (!more) break;
  }
  route();
}

async function addFromGallery(piece) {
  const files = await pickFiles({ accept: 'image/*', multiple: true });
  if (!files.length) return;
  files.sort((a, b) => a.lastModified - b.lastModified || a.name.localeCompare(b.name));
  let auto = false;
  for (let i = 0; i < files.length; i++) {
    showBusy(`Foto ${i + 1} van ${files.length} openen…`);
    const canvas = await fileToCanvas(files[i]);
    hideBusy();
    let res;
    if (auto) res = { canvas, corners: detectCorners(canvas).corners, enhance: true };
    else {
      res = await openCropper(canvas, { counter: `${i + 1} van ${files.length}`, allowBatch: files.length - i > 1 });
      if (!res) break;
      if (res.batch) auto = true;
    }
    await storePage(piece, res);
  }
  route();
}

async function addFromPdf(piece) {
  const [file] = await pickFiles({ accept: 'application/pdf' });
  if (!file) return;
  showBusy('PDF openen…');
  try {
    await pdfToCanvases(file, async (canvas, n, total) => {
      showBusy(`PDF-bladzijde ${n} van ${total}…`);
      await storePage(piece, { canvas, corners: fullCorners(canvas.width, canvas.height), enhance: false });
    });
    toast('PDF toegevoegd');
  } catch (e) {
    toast(e.message, 4000);
  } finally {
    hideBusy();
  }
  route();
}

// ---------- spelen ----------
async function playView(id, startPage) {
  const piece = await db.getPiece(id);
  if (!piece) return go('#/');
  const pages = await db.getPagesFor(piece);
  if (!pages.length) return go('#/piece/' + id);
  piece.lastOpened = Date.now();
  await db.putPiece(piece);
  // stond er al een leesweergave open (bijv. ander stuk of andere startbladzijde)? eerst sluiten
  if (viewer) { const old = viewer; viewer = null; old.exit(); }
  app.replaceChildren();
  const start = { page: startPage != null && startPage !== '' ? Number(startPage) : (piece.lastPosition?.page || 0) };
  viewer = openViewer({
    piece, pages, start,
    settings: await getViewSettings(),
    onSettings: (patch) => saveViewSettings(patch),
    onPiecePatch: async (patch) => {
      const fresh = await db.getPiece(id);
      if (fresh) { Object.assign(fresh, patch); await db.putPiece(fresh); }
    },
    onJumps: async (jumps) => {
      const fresh = await db.getPiece(id);
      if (fresh) { fresh.jumps = jumps; await db.putPiece(fresh); }
    },
    onLayout: async (i, layout) => {
      const pg = await db.getPage(pages[i].id);
      if (pg) { Object.assign(pg, layout); await db.putPage(pg); }
    },
    onPosition: async ({ page }) => {
      const fresh = await db.getPiece(id);
      if (!fresh) return;
      fresh.lastPosition = { page, at: Date.now() };
      await db.putPiece(fresh);
    },
    onExit: () => { if (viewer) { viewer = null; go('#/piece/' + id); } },
  });
}

// ---------- instellingen ----------
async function settingsView() {
  const v = await getViewSettings();
  const radio = (name, value, label, desc) => {
    const inp = h('input', { type: 'radio', name, value: String(value) });
    inp.checked = String(v[name]) === String(value);
    inp.addEventListener('change', () => saveViewSettings({ [name]: typeof value === 'number' ? Number(inp.value) : (value === true || value === false ? inp.value === 'true' : inp.value) }));
    return h('label', { class: 'radio' }, inp, h('span', null, h('b', null, label), desc ? h('small', null, desc) : null));
  };

  const storageInfo = h('p', { class: 'muted' }, 'Opslag berekenen…');
  (async () => {
    try {
      const est = await navigator.storage?.estimate?.();
      const persisted = await navigator.storage?.persisted?.();
      const mb = (x) => (x / 1024 / 1024).toFixed(0) + ' MB';
      storageInfo.textContent = est ? `In gebruik: ${mb(est.usage)} · ${persisted ? 'Opslag is vastgezet ✓' : 'Opslag is nog niet vastgezet'}` : 'Onbekend';
    } catch { storageInfo.textContent = 'Onbekend'; }
  })();

  app.replaceChildren(
    topbar('Instellingen', { back: '#/' }),
    h('main', { class: 'page' },
      h('section', { class: 'card' },
        h('h2', null, 'Bladmuziek lezen'),
        h('p', { class: 'muted' }, 'Tik rechts (of in het midden) op het scherm voor verder, links voor terug. Tik bovenaan in het midden voor de knoppenbalk.'),
        h('h3', null, 'Stand van het scherm tijdens het spelen'),
        radio('orient', 'landscape', 'Altijd liggend (aanbevolen)', 'Draait het scherm vanzelf liggend als je op ▶ Spelen tikt, ook als automatisch draaien op je telefoon uit staat. Na het spelen gaat alles terug.'),
        radio('orient', 'portrait', 'Altijd staand'),
        radio('orient', 'auto', 'Zoals je telefoon', 'Volgt de instelling "automatisch draaien" van je telefoon.'),
        h('p', { class: 'muted' }, 'Tijdens het spelen wissel je met de knop ▭ / ▯ in de knoppenbalk.'),
        h('h3', null, 'Manier van omslaan'),
        radio('mode', 'scroll', 'Doorlopend (aanbevolen)', 'De muziek regel voor regel, zo groot mogelijk. Elke tik toont de volgende regels. Beste op een telefoon (liggend).'),
        radio('mode', 'page', 'Per pagina', 'Eén hele bladzijde per keer, zoals een boek.'),
        h('h3', null, 'Regels muziek in beeld (doorlopend)'),
        radio('lines', 2, '2 regels', 'Grootste noten, vaker tikken.'),
        radio('lines', 3, '3 regels (aanbevolen)', 'De noten worden iets kleiner zodat er drie regels passen.'),
        radio('lines', 4, '4 regels', 'Kleinste noten, minst tikken.'),
        h('p', { class: 'muted' }, 'Je kunt dit tijdens het spelen ook wisselen met de knop ☰ in de knoppenbalk.'),
        h('h3', null, 'Regels breder trekken'),
        radio('stretch', 2, 'Volle breedte (aanbevolen)', 'Elke regel wordt uitgerekt tot de schermbreedte, met dezelfde hoogte en dezelfde maten. Noten worden iets breder.'),
        radio('stretch', 1.3, 'Een beetje', 'Hooguit 1,3 keer zo breed: bijna niet te zien.'),
        radio('stretch', 1, 'Uit', 'Precies de verhoudingen van je scan.'),
        h('p', { class: 'muted' }, 'Tijdens het spelen wissel je snel met de knop ↔ in de knoppenbalk.'),
        h('h3', null, 'Opschuiven bij doorlopend'),
        radio('snap', true, 'Per regel muziek (aanbevolen)', 'Elke tik toont een heel nieuw scherm met de eerstvolgende regels. Er wordt nooit een regel doormidden gesneden.'),
        radio('snap', false, 'Vast stuk', 'Schuift steeds een vast stuk op (zie hieronder).'),
        h('h3', null, 'Grootte van een vast stuk'),
        radio('step', 0.5, 'Half scherm'),
        radio('step', 0.75, 'Driekwart scherm'),
        radio('step', 0.92, 'Bijna heel scherm'),
        h('h3', null, 'Halve-pagina-omslag (per pagina)'),
        radio('halfTurn', true, 'Aan', 'Eerst verschijnt de bovenste helft van de volgende bladzijde, terwijl je de onderkant nog speelt.'),
        radio('halfTurn', false, 'Uit', 'Meteen de hele volgende bladzijde.'),
        h('h3', null, 'Tikzone voor terug'),
        radio('backZone', 0.33, 'Linker derde van het scherm'),
        radio('backZone', 0.2, 'Smal randje links', 'Minder kans dat je per ongeluk teruggaat.')),
      h('section', { class: 'card' },
        h('h2', null, 'Omslaan zonder handen'),
        h('p', { class: 'muted' }, 'De voorcamera kijkt tijdens het spelen mee naar een klein gebaar. Alles blijft op je telefoon; er worden geen beelden opgeslagen of verstuurd. Tijdens het spelen zet je het aan of uit met de knop 🙂 in de knoppenbalk.'),
        h('h3', null, 'Gebaar'),
        radio('gestures', 'off', 'Uit'),
        radio('gestures', 'turn', 'Kort opzij kijken', 'Even echt naar rechts kijken (hoofd én ogen) = verder, naar links = terug. Meebewegen met je lijf terwijl je blijft lezen telt niet.'),
        h('h3', null, 'Gevoeligheid'),
        radio('gestureSens', 'laag', 'Laag', 'Een duidelijk gebaar nodig; minst kans op per ongeluk omslaan.'),
        radio('gestureSens', 'normaal', 'Normaal'),
        radio('gestureSens', 'hoog', 'Hoog', 'Een klein gebaar is al genoeg.'),
        h('h3', null, 'Richting'),
        radio('gestureFlip', false, 'Rechts = verder'),
        radio('gestureFlip', true, 'Links = verder', 'Kies dit als het testscherm de verkeerde kant op reageert.'),
        h('button', { class: 'btn primary', type: 'button', style: 'margin-top:10px', onclick: testGestures }, '🎥 Afstellen en testen')),
      h('section', { class: 'card' },
        h('h2', null, 'Back-up'),
        h('p', { class: 'muted' }, 'Je bladmuziek staat alleen op deze telefoon. Maak af en toe een back-up en bewaar die bijvoorbeeld in Google Drive.'),
        h('div', { class: 'add-row' },
          h('button', { class: 'btn primary', type: 'button', onclick: doBackup }, '⬇ Back-up maken'),
          h('button', { class: 'btn', type: 'button', onclick: doRestore }, '⬆ Back-up terugzetten')),
        storageInfo,
        h('button', { class: 'btn small', type: 'button', onclick: async () => {
          const ok = await navigator.storage?.persist?.();
          toast(ok ? 'Opslag vastgezet ✓' : 'Niet gelukt. Installeer de app op je startscherm en probeer opnieuw.', 3500);
          route();
        } }, 'Opslag vastzetten')),
      h('p', { class: 'muted center' }, 'Bladmuziek · fase 1')));
}

// Testscherm: eerst afstellen op jouw gebaar, daarna live zien of het herkend wordt
async function testGestures() {
  let v = await getViewSettings();
  const mode = 'turn';
  const calibrated = () => !!v.gestureCalib?.[mode];

  const status = h('p', { class: 'muted' }, '');
  const zl = h('div', { class: 'zone l' }, '← terug'), zr = h('div', { class: 'zone r' }, 'verder →');
  const needle = h('div', { class: 'needle' });
  const meter = h('div', { class: 'gmeter' }, zl, zr, needle);
  let nNext = 0, nPrev = 0;
  const cNext = h('span', null, 'verder: 0'), cPrev = h('span', null, 'terug: 0');
  const calState = h('p', { class: 'calstate' });
  const big = h('div', { class: 'calbig', hidden: true });
  const calBtn = h('button', { class: 'btn', type: 'button' }, '🎯 Afstellen op mijn gebaar');
  const intro = h('p', null, 'Kijk kort echt naar rechts (hoofd én ogen), terug naar het scherm, en daarna naar links. Beweeg ook eens met je lijf mee terwijl je naar het scherm blijft kijken: dan hoort er niets te gebeuren.');
  const body = h('div', { class: 'gtest' }, calState, calBtn, big, intro, meter, h('div', { class: 'gcount' }, cPrev, cNext), status,
    h('p', { class: 'muted' }, 'Gebeurt er te weinig of juist te veel? Pas de gevoeligheid aan, of stel opnieuw af.'));
  const syncCal = () => {
    calState.textContent = calibrated() ? '✓ Afgesteld op jouw gebaar' : 'Nog niet afgesteld: doe dit eerst, dan werkt het het best.';
    calState.classList.toggle('ok', calibrated());
  };
  syncCal();

  const flash = (el) => { el.classList.add('hit'); setTimeout(() => el.classList.remove('hit'), 450); };
  let handle = null, closed = false, busy = false;
  const setStatus = (st, msg) => {
    status.textContent = st === 'ok' ? '✓ Gezicht gevonden' : st === 'geen-gezicht' ? 'Geen gezicht in beeld: houd je telefoon voor je.' : st === 'laden' ? 'Camera en herkenning starten… (de eerste keer duurt dit even)' : (msg || 'Er ging iets mis');
  };
  const startLive = () => {
    startGestures({
      mode, sensitivity: v.gestureSens, flip: v.gestureFlip, calib: v.gestureCalib,
      onSignal: (s, thr) => {
        if (s == null) return;
        // naald: midden = neutraal, rand van de gekleurde zone = drempel
        let x = v.gestureFlip ? -s : s;
        needle.style.left = Math.max(2, Math.min(98, 50 + (x / thr) * 24)) + '%';
      },
      onGesture: (dir) => {
        if (dir === 'next') { nNext++; cNext.textContent = `verder: ${nNext}`; flash(zr); }
        else { nPrev++; cPrev.textContent = `terug: ${nPrev}`; flash(zl); }
      },
      onStatus: setStatus,
    }).then((x) => { handle = x; if (closed || busy) x.stop(); });
  };

  calBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true; calBtn.disabled = true;
    handle?.stop(); handle = null;
    big.hidden = false;
    const text = {
      neutral: 'Kijk gewoon naar het scherm',
      right: 'Kijk naar RECHTS (hoofd en ogen) en houd vast',
      left: 'Kijk naar LINKS (hoofd en ogen) en houd vast',
    };
    const res = await recordCalibration(mode, {
      onStatus: (st, msg) => { if (st === 'fout' || st === 'laden') setStatus(st, msg); },
      onStep: (phase, sec) => { big.textContent = sec === 'klaar' ? `${text[phase]}…` : `${text[phase]}  ${sec}`; },
    });
    big.hidden = true;
    if (res.ok) {
      const gestureCalib = { ...(v.gestureCalib || {}), [mode]: res.calib };
      await saveViewSettings({ gestureCalib });
      v = await getViewSettings();
      toast('Afgesteld ✓ Probeer het nu uit.');
    } else {
      toast(res.reason, 5000);
    }
    syncCal();
    busy = false; calBtn.disabled = false;
    if (!closed) startLive();
  });

  startLive();
  await dialog({ title: 'Afstellen en testen: opzij kijken', body, buttons: [{ label: 'Klaar', value: true, primary: true }] });
  closed = true;
  handle?.stop();
}

async function doBackup() {
  try {
    showBusy('Back-up maken…');
    const blob = await makeBackup((d, t) => showBusy(`Back-up maken… ${d}/${t}`));
    const date = new Date().toISOString().slice(0, 10);
    downloadBlob(blob, `bladmuziek-backup-${date}.bladmuziek`);
    toast('Back-up staat in je Downloads');
  } catch (e) {
    toast('Back-up mislukt: ' + e.message, 4000);
  } finally { hideBusy(); }
}

async function doRestore() {
  const [file] = await pickFiles({ accept: '' });
  if (!file) return;
  if (!(await confirmDialog('Back-up terugzetten?', 'Stukken uit de back-up worden toegevoegd. Stukken die al bestaan worden vervangen door de versie uit de back-up.', 'Terugzetten'))) return;
  try {
    showBusy('Terugzetten…');
    const r = await restoreBackup(file, (d, t) => showBusy(`Terugzetten… ${d}/${t}`));
    toast(`${r.pieces} stukken en ${r.pages} bladzijden teruggezet`, 3500);
  } catch (e) {
    toast('Terugzetten mislukt: ' + e.message, 4000);
  } finally { hideBusy(); }
}

// ---------- start ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Eenmalig: oude labels "Kan ik spelen" / "Aan het oefenen" omzetten naar de tabbladen Repertoire / In studie
async function migrateStatus() {
  const OLD = ['Kan ik spelen', 'Aan het oefenen', 'Wil ik leren'];
  for (const p of await db.getPieces()) {
    if (p.status && !(p.labels || []).some((l) => OLD.includes(l))) continue;
    p.status = statusOf(p);
    p.labels = (p.labels || []).filter((l) => !OLD.includes(l));
    await db.putPiece(p);
  }
}
migrateStatus().catch(() => {}).finally(route);
