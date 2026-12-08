// Leesweergave achter de piano.
// Twee manieren:
//  - 'scroll': alle bladzijden onder elkaar, schermbreed; "verder" schuift een stuk op
//  - 'page':   één bladzijde per keer, met optioneel halve-pagina-omslag
import { h, blobUrl, actionSheet, toast } from './ui.js';
import { lineList, lineIndex, playOrder, JUMP_TYPES } from './jumps.js';
import { applyLayout, LAYOUT_VERSION } from './systems.js';
import { startGestures } from './gestures.js';
import { createMetronome, createTapTempo, tempoName } from './metronome.js';

export const DEFAULT_VIEW = { mode: 'scroll', snap: true, lines: 3, stretch: 2, gestures: 'off', gestureSens: 'normaal', gestureFlip: false, orient: 'landscape', useJumps: true, step: 0.75, halfTurn: true, backZone: 0.33 };

export function openViewer({ piece, pages, settings, start, onExit, onPosition, onSettings, onLayout, onJumps, onPiecePatch }) {
  const s = { ...DEFAULT_VIEW, ...settings };
  const urls = pages.map((p) => blobUrl(p.blob));
  const n = pages.length;
  let active = true;

  // ---------- opbouw ----------
  const scrollBox = h('div', { class: 'v-scroll' });
  const marker = h('div', { class: 'v-marker' });
  const pageImgs = pages.map((p, i) => h('img', { class: 'v-page', src: urls[i], width: p.w, height: p.h, alt: `Bladzijde ${i + 1}`, draggable: 'false', decoding: 'async' }));
  // elke bladzijde in een "venster" dat de witte kantlijnen links en rechts wegsnijdt
  const imgs = pageImgs.map((img) => h('div', { class: 'v-pagewrap' }, img));
  scrollBox.append(...imgs, marker);

  const vcrop = pages.map(() => ({ top: 0, imgH: 0 }));
  // Formaat zo kiezen dat er (ongeveer) s.lines regels muziek tegelijk in beeld passen
  function layoutScroll() {
    const withX = pages.filter((p) => p.xr);
    const left = withX.length ? Math.min(...withX.map((p) => p.xr.left)) : 0;
    const right = withX.length ? Math.max(...withX.map((p) => p.xr.right)) : 1;
    const crop = Math.max(0.5, right - left);
    const ratios = [];
    for (const p of pages) for (const sy of p.systems || []) ratios.push((sy.bottom - sy.top) * p.h / p.w);
    ratios.sort((a, b) => a - b);
    // met de hoogste regels rekenen, zodat er altijd s.lines volledige regels passen
    const sysRatio = ratios.length ? ratios[Math.min(ratios.length - 1, Math.floor(ratios.length * 0.9))] : 0;
    const cw = scrollBox.clientWidth, vh = scrollBox.clientHeight;
    let W = cw;
    if (s.lines > 0 && sysRatio > 0) W = Math.min(cw, (vh * crop) / (s.lines * sysRatio) * 0.97);
    W = Math.max(Math.min(cw, 240), W);
    const imgW = W / crop;
    pages.forEach((p, i) => {
      const imgH = imgW * p.h / p.w;
      // alleen de muziek tonen: tekst onder de laatste regel (voetnoten, copyright) en
      // witruimte boven de eerste regel wegsnijden; bij bladzijde 1 blijft de titel staan
      const sys = p.systems || [];
      const top = sys.length && i > 0 ? sys[0].top : 0;
      const bot = sys.length ? sys[sys.length - 1].bottom : 1;
      vcrop[i] = { top, imgH };
      imgs[i].style.width = W + 'px';
      imgs[i].style.height = ((bot - top) * imgH) + 'px';
      pageImgs[i].style.width = imgW + 'px';
      pageImgs[i].style.marginLeft = (-left * imgW) + 'px';
      pageImgs[i].style.marginTop = (-top * imgH) + 'px';
    });
  }

  // ---------- regel-voor-regel weergave ("vakken") ----------
  // Elke herkende regel krijgt een eigen vak van 1/N schermhoogte en wordt daarin zo groot
  // mogelijk getoond (strak bijgesneden). Zo staan er altijd precies N regels in beeld.
  const slotList = h('div', { class: 'v-slots' });
  scrollBox.append(slotList);
  let slots = []; // { page, sy, line, el, clip, img }
  let editMode = false;       // bewerken van sprongen
  let pendingJump = null;     // sprong waarvan het doel nog gekozen moet worden
  let slotH = 0, slotN = 0;

  function slotsReady() {
    return s.snap && pages.every((p) => p.layoutV === LAYOUT_VERSION && (p.systems || []).length && p.systems[0].inkTop != null);
  }
  // Regels in speelvolgorde (met herhalingen en sprongen), of in bladzijde-volgorde tijdens bewerken
  function jumpsAsIndex(lines) {
    return (piece.jumps || []).map((j) => ({ ...j, from: lineIndex(lines, j.from), to: j.to ? lineIndex(lines, j.to) : -1 }));
  }
  function buildSlots() {
    const lines = lineList(pages);
    const jumps = jumpsAsIndex(lines);
    const order = editMode || !s.useJumps ? lines.map((_, line) => ({ line, jump: null })) : playOrder(lines.length, jumps);
    slots = order.map(({ line, jump }, k) => {
      const { page, sys } = lines[line];
      const sy = pages[page].systems[sys];
      const img = h('img', { class: 'v-slotimg', src: urls[page], alt: '', draggable: 'false', decoding: 'async' });
      const clip = h('div', { class: 'v-clip' }, img);
      const badges = [];
      if (editMode) {
        badges.push(h('span', { class: 'v-lnum' }, `regel ${line + 1}`));
        for (const j of jumps.filter((x) => x.from === line)) {
          badges.push(h('span', { class: 'v-jump' }, JUMP_TYPES[j.type].short + (j.to >= 0 ? ` naar regel ${j.to + 1}` : '')));
        }
        if (pendingJump?.from === line) badges.push(h('span', { class: 'v-jump pending' }, 'van hier…'));
      } else if (jump) {
        badges.push(h('span', { class: 'v-jump' }, JUMP_TYPES[jump.type].short + (jump.to >= 0 ? ` naar regel ${jump.to + 1}` : '')));
      }
      const afterJump = !editMode && k > 0 && order[k - 1].jump && order[k - 1].jump.type !== 'fine';
      const el = h('div', { class: 'v-slot' + (editMode ? ' editing' : '') + (afterJump ? ' after-jump' : '') }, clip, ...badges);
      return { page, sy, line, el, clip, img };
    });
    slotList.replaceChildren(...slots.map((x) => x.el));
  }
  function layoutSlots() {
    if (!slots.length) buildSlots();
    const cw = scrollBox.clientWidth, vh = scrollBox.clientHeight;
    // in staande stand passen er vaak meer regels op de volle breedte: dan er meer tonen
    const ratios = slots.map(({ page, sy }) => ((sy.inkBottom - sy.inkTop) * pages[page].h) / ((sy.r - sy.l) * pages[page].w)).sort((a, b) => a - b);
    const med = ratios[Math.floor(ratios.length / 2)] || 0.2;
    slotN = Math.max(s.lines, Math.min(8, Math.floor(vh / (cw * med))));
    slotH = vh / slotN;
    // ruimte onderaan zodat ook het laatste scherm met de laatste (paar) regels bovenaan kan staan
    slotList.style.paddingBottom = (slotN - 1) * slotH + 'px';
    for (const { page, sy, el, clip, img } of slots) {
      const p = pages[page];
      const rw = (sy.r - sy.l) * p.w, rh = (sy.inkBottom - sy.inkTop) * p.h;
      // hoogte: zo groot als in het vak past; breedte: daarna (optioneel) uitrekken tot de schermbreedte
      const scY = Math.min((cw * 0.99) / rw, (slotH * 0.98) / rh);
      const scX = Math.min((cw * 0.99) / rw, scY * Math.max(1, s.stretch || 1));
      el.style.height = slotH + 'px';
      clip.style.width = rw * scX + 'px';
      clip.style.height = rh * scY + 'px';
      img.style.width = p.w * scX + 'px';
      img.style.height = p.h * scY + 'px';
      img.style.marginLeft = -sy.l * p.w * scX + 'px';
      img.style.marginTop = -sy.inkTop * p.h * scY + 'px';
    }
  }
  const slotIndex = () => (slotH ? Math.round((animTarget ?? scrollBox.scrollTop) / slotH) : 0);

  function layoutContinuous() {
    const on = slotsReady();
    root.classList.toggle('slots', on);
    jumpBtn.hidden = !on;
    if (on) layoutSlots(); else layoutScroll();
  }

  // Bladzijden van vóór deze versie: indeling nu uitrekenen en bewaren
  pageImgs.forEach((img, i) => {
    if (pages[i].layoutV === LAYOUT_VERSION) return;
    const run = () => {
      const { systems, xr, firstStaff, layoutV } = applyLayout(pages[i], img);
      onLayout?.(i, { systems, xr, firstStaff, layoutV });
      slots = [];
      if (s.mode === 'scroll') keepPosition(layoutContinuous);
    };
    if (img.complete && img.naturalWidth) run(); else img.addEventListener('load', run, { once: true });
  });

  // Bij een andere schermgrootte op dezelfde plek in de muziek blijven
  function keepPosition(fn) {
    if (root.classList.contains('slots') && slots.length) {
      const k = slotIndex();
      const sl = slots[k];
      fn();
      if (root.classList.contains('slots')) { scrollBox.scrollTop = k * slotH; return; }
      if (sl) scrollToPage(sl.page, false);
      return;
    }
    const i = currentPage();
    const frac = imgs[i] ? (scrollBox.scrollTop - imgs[i].offsetTop) / imgs[i].offsetHeight : 0;
    fn();
    if (root.classList.contains('slots')) { scrollToPage(i, false); return; }
    if (imgs[i]) scrollBox.scrollTop = imgs[i].offsetTop + frac * imgs[i].offsetHeight;
  }

  const imgA = h('img', { class: 'v-pimg', draggable: 'false', alt: '' });
  const imgB = h('img', { class: 'v-pimg v-top-half', draggable: 'false', alt: '' });
  const halfLine = h('div', { class: 'v-halfline' });
  const frame = h('div', { class: 'v-frame' }, imgA, imgB, halfLine);
  const pagedBox = h('div', { class: 'v-paged' }, frame);

  const counter = h('span', { class: 'v-counter' });
  const modeBtn = h('button', { class: 'v-btn', type: 'button', onclick: () => { toggleMode(); keepBar(); } });
  // aantal regels in beeld: 2 → 3 → 4 → 2
  const linesBtn = h('button', { class: 'v-btn v-lines', type: 'button', onclick: () => {
    s.lines = s.lines >= 4 ? 2 : s.lines + 1;
    onSettings?.({ lines: s.lines });
    syncLines();
    keepPosition(layoutContinuous);
    keepBar();
  } });
  const syncLines = () => { linesBtn.textContent = `☰ ${s.lines} regels`; };
  syncLines();
  // breder trekken aan/uit (om snel te vergelijken)
  let lastStretch = s.stretch > 1 ? s.stretch : 2;
  const stretchBtn = h('button', { class: 'v-btn', type: 'button', onclick: () => {
    if (s.stretch > 1) { lastStretch = s.stretch; s.stretch = 1; } else s.stretch = lastStretch;
    onSettings?.({ stretch: s.stretch });
    syncStretch();
    keepPosition(layoutContinuous);
    keepBar();
  } });
  const syncStretch = () => { stretchBtn.textContent = s.stretch > 1 ? '↔ Breed' : '↔ Origineel'; };
  // liggend / staand vastzetten tijdens het spelen (werkt ook als automatisch draaien uit staat)
  const orientBtn = h('button', { class: 'v-btn', type: 'button', onclick: async () => {
    s.orient = s.orient === 'landscape' ? 'portrait' : 'landscape';
    onSettings?.({ orient: s.orient });
    syncOrient();
    await applyOrientation();
    keepBar();
  } });
  const syncOrient = () => { orientBtn.textContent = s.orient === 'portrait' ? '▯ Staand' : '▭ Liggend'; orientBtn.hidden = s.orient === 'auto'; };
  syncStretch();
  // omslaan door opzij te kijken (aan/uit)
  let lastGesture = s.gestures !== 'off' ? s.gestures : 'turn';
  const gestBtn = h('button', { class: 'v-btn', type: 'button', onclick: () => {
    if (s.gestures !== 'off') { lastGesture = s.gestures; s.gestures = 'off'; } else s.gestures = lastGesture;
    onSettings?.({ gestures: s.gestures });
    syncGestures();
    keepBar();
  } });
  const camDot = h('div', { class: 'v-cam', hidden: true, 'aria-hidden': 'true' });
  const jumpBtn = h('button', { class: 'v-btn', type: 'button', onclick: () => { setEditMode(!editMode); } }, '↩ Sprongen');
  const editText = h('span', { class: 'v-edit-text' });
  const followBtn = h('button', { class: 'v-btn', type: 'button', onclick: () => {
    s.useJumps = !s.useJumps; onSettings?.({ useJumps: s.useJumps }); syncEditBanner();
  } });
  const editBanner = h('div', { class: 'v-edit', hidden: true }, editText, followBtn,
    h('button', { class: 'v-btn primary', type: 'button', onclick: () => setEditMode(false) }, 'Klaar'));
  // ---------- metronoom ----------
  const metro = createMetronome();
  metro.bpm = piece.bpm || 72;
  metro.beats = piece.beats || 4;
  const tap = createTapTempo();
  const bpmOut = h('span', { class: 'm-bpm' });
  const nameOut = h('span', { class: 'm-name' });
  const playBtn = h('button', { class: 'v-btn primary m-play', type: 'button' });
  const beatsSel = h('select', { class: 'm-sel', 'aria-label': 'Maatsoort' },
    ...[[1, 'geen accent'], [2, '2/4'], [3, '3/4'], [4, '4/4'], [6, '6/8']].map(([v, t]) => h('option', { value: String(v) }, t)));
  const pulse = h('span', { class: 'm-dot' });
  const metroBtn = h('button', { class: 'v-btn', type: 'button', onclick: () => { metroPanel.hidden = !metroPanel.hidden; syncMetro(); keepBar(); } });
  let saveTimer;
  const saveTempo = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => onPiecePatch?.({ bpm: metro.bpm, beats: metro.beats }), 600); };
  const setBpm = (v) => { metro.bpm = v; syncMetro(); saveTempo(); };
  const metroPanel = h('div', { class: 'v-metro', hidden: true },
    playBtn,
    h('button', { class: 'v-btn', type: 'button', 'aria-label': 'Langzamer', onclick: () => setBpm(metro.bpm - (metro.bpm > 120 ? 4 : 2)) }, '−'),
    h('span', { class: 'm-val' }, pulse, bpmOut, nameOut),
    h('button', { class: 'v-btn', type: 'button', 'aria-label': 'Sneller', onclick: () => setBpm(metro.bpm + (metro.bpm >= 120 ? 4 : 2)) }, '+'),
    h('button', { class: 'v-btn', type: 'button', onclick: () => { const b = tap(); if (b) setBpm(b); } }, 'Tik'),
    beatsSel,
    h('button', { class: 'v-btn', type: 'button', 'aria-label': 'Sluiten', onclick: () => { metroPanel.hidden = true; syncMetro(); } }, '✕'));
  beatsSel.value = String(metro.beats);
  beatsSel.addEventListener('change', () => { metro.beats = Number(beatsSel.value); saveTempo(); });
  playBtn.addEventListener('click', () => { metro.running ? metro.stop() : metro.start(); syncMetro(); });
  metro.onBeat((b, accent) => {
    pulse.classList.remove('on', 'acc'); void pulse.offsetWidth;
    pulse.classList.add('on'); if (accent) pulse.classList.add('acc');
  });
  function syncMetro() {
    bpmOut.textContent = String(metro.bpm);
    nameOut.textContent = tempoName(metro.bpm);
    playBtn.textContent = metro.running ? '■ Stop' : '▶ Start';
    metroBtn.textContent = metro.running ? `♩ ${metro.bpm} ●` : '♩ Metronoom';
    metroBtn.classList.toggle('on', metro.running);
  }
  syncMetro();

  const bar = h('div', { class: 'v-bar' },
    h('button', { class: 'v-btn', type: 'button', onclick: exit, 'aria-label': 'Terug' }, '←'),
    h('span', { class: 'v-title' }, piece.title),
    counter,
    linesBtn,
    stretchBtn,
    jumpBtn,
    metroBtn,
    gestBtn,
    orientBtn,
    modeBtn,
    h('button', { class: 'v-btn', type: 'button', onclick: () => { toggleFullscreen(); keepBar(); }, 'aria-label': 'Volledig scherm' }, '⛶'));
  const pageBadge = h('div', { class: 'v-badge' });
  const root = h('div', { class: 'viewer' }, scrollBox, pagedBox, bar, pageBadge, camDot, editBanner, metroPanel);
  document.body.append(root);
  document.body.classList.add('playing');

  // ---------- toestand ----------
  let pageIdx = Math.min(n - 1, Math.max(0, start?.page || 0));
  let half = false;

  function syncMode() {
    root.dataset.mode = s.mode;
    modeBtn.textContent = s.mode === 'scroll' ? '⇅ Doorlopend' : '▭ Per pagina';
    linesBtn.hidden = s.mode !== 'scroll';
    stretchBtn.hidden = s.mode !== 'scroll';
    if (s.mode === 'page') renderPaged();
    else layoutContinuous();
    updateCounter();
  }

  function toggleMode() {
    const cur = currentPage();
    s.mode = s.mode === 'scroll' ? 'page' : 'scroll';
    onSettings?.({ mode: s.mode });
    if (s.mode === 'page') { pageIdx = cur; half = false; syncMode(); }
    else { syncMode(); scrollToPage(cur, false); }
  }

  // ---------- doorlopend ----------
  function scrollToPage(i, smooth) {
    if (root.classList.contains('slots')) {
      const k = Math.max(0, slots.findIndex((x) => x.page >= i));
      return animateScroll(k * slotH, smooth ? 220 : 0);
    }
    const top = imgs[i]?.offsetTop ?? 0;
    animateScroll(top, smooth ? 220 : 0);
  }

  let anim, animDone, animTarget = null;
  function animateScroll(target, ms) {
    cancelAnimationFrame(anim);
    clearTimeout(animDone);
    const max = scrollBox.scrollHeight - scrollBox.clientHeight;
    target = Math.max(0, Math.min(max, target));
    const from = scrollBox.scrollTop;
    const finish = () => { cancelAnimationFrame(anim); scrollBox.scrollTop = target; animTarget = null; };
    if (!ms) return finish();
    animTarget = target;
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      scrollBox.scrollTop = from + (target - from) * e;
      if (k < 1) anim = requestAnimationFrame(step);
      else finish();
    };
    anim = requestAnimationFrame(step);
    animDone = setTimeout(finish, ms + 80); // vangnet als het scherm animaties vertraagt
  }

  // Alle regels (systemen) van alle bladzijden, in pixels binnen de scrollbox
  function systemRects() {
    const out = [];
    pages.forEach((p, i) => {
      const wrap = imgs[i], { top, imgH } = vcrop[i];
      for (const sy of p.systems || []) out.push({ top: wrap.offsetTop + (sy.top - top) * imgH, bottom: wrap.offsetTop + (sy.bottom - top) * imgH });
    });
    return out;
  }

  function flashSystem(r) {
    // markeert even de regel die nu bovenaan staat: hier speel je verder
    marker.style.top = r.top + 'px';
    marker.style.height = (r.bottom - r.top) + 'px';
    marker.classList.remove('show'); void marker.offsetWidth; marker.classList.add('show');
  }

  const PAD = 4;
  function scrollNext(dir) {
    if (root.classList.contains('slots')) {
      // Per tik een heel nieuw scherm: de eerstvolgende N regels (geen herhaling).
      // Terug: het vorige scherm.
      const k = slotIndex();
      const to = dir > 0 ? k + slotN : Math.max(0, k - slotN);
      if (to >= slots.length || to === k) return flashEnd();
      animateScroll(to * slotH, 220);
      if (dir > 0) flashSystem({ top: to * slotH, bottom: (to + 1) * slotH });
      return;
    }
    const vh = scrollBox.clientHeight;
    // snel achter elkaar tikken: rekenen vanaf waar de vorige tik naartoe ging
    const vt = animTarget ?? scrollBox.scrollTop, vb = vt + vh;
    const max = scrollBox.scrollHeight - vh;
    const sys = s.snap ? systemRects() : [];

    if (sys.length) {
      let target = null, flash = null;
      if (dir > 0) {
        // De onderste regel die nog helemaal te zien is (die speel je nu) gaat bovenaan staan;
        // wat daarna komt verschijnt eronder.
        const full = sys.filter((r) => r.top >= vt - PAD && r.bottom <= vb + PAD);
        const cur = sys.find((r) => r.bottom > vt + PAD);
        if (!full.length && cur && cur.bottom > vb + PAD) {
          // regel is hoger dan het scherm: eerst de rest van deze regel laten zien
          const nxt = sys[sys.indexOf(cur) + 1];
          target = Math.min(vt + vh * s.step, nxt ? nxt.top - PAD : Infinity);
        } else {
          let cand = full.length ? full[full.length - 1] : sys.find((r) => r.top > vt + PAD);
          // staat die regel al bovenaan (afronding meegerekend)? dan de volgende
          if (cand && cand.top - PAD <= vt + 3) cand = sys[sys.indexOf(cand) + 1];
          if (cand) { target = cand.top - PAD; flash = cand; }
          else if (vt < max - 1) target = max;
        }
      } else {
        // Terug: de regel die nu bovenaan staat komt onderaan, met de regels ervoor erboven.
        // bovenste regel die echt in beeld is (niet een randje van de vorige)
        const topSys = sys.find((r) => r.bottom > vt + Math.min(40, (r.bottom - r.top) / 3)) || sys[0];
        const want = topSys.bottom - vh;
        const cand = sys.find((r) => r.top - PAD >= want);
        target = cand && cand.top - PAD < vt - PAD ? cand.top - PAD : vt - vh * s.step;
      }
      if (target == null || Math.abs(Math.min(max, Math.max(0, target)) - vt) < 2) return flashEnd();
      animateScroll(target, 220);
      if (flash && target <= max) flashSystem(flash);
      return;
    }

    // Geen regels herkend: vaste stap
    if ((dir > 0 && vt >= max - 1) || (dir < 0 && vt <= 0)) return flashEnd();
    if (dir > 0) {
      marker.style.top = vb + 'px';
      marker.style.height = '0px';
      marker.classList.remove('show'); void marker.offsetWidth; marker.classList.add('show');
    }
    animateScroll(vt + vh * s.step * dir, 200);
  }

  function currentPage() {
    if (s.mode === 'page') return pageIdx;
    if (root.classList.contains('slots') && slots.length) {
      // de bladzijde van de regel die je nu speelt (bovenste regel)
      return slots[Math.min(slots.length - 1, slotIndex())].page;
    }
    const mid = scrollBox.scrollTop + scrollBox.clientHeight * 0.35;
    let idx = 0;
    for (let i = 0; i < imgs.length; i++) if (imgs[i].offsetTop <= mid) idx = i;
    return idx;
  }

  // ---------- per pagina ----------
  function fitFrame() {
    const p = pages[pageIdx];
    const W = pagedBox.clientWidth, H = pagedBox.clientHeight;
    const sc = Math.min(W / p.w, H / p.h);
    frame.style.width = p.w * sc + 'px';
    frame.style.height = p.h * sc + 'px';
  }
  function renderPaged() {
    imgA.src = urls[pageIdx];
    const showHalf = half && pageIdx < n - 1;
    imgB.hidden = !showHalf; halfLine.hidden = !showHalf;
    if (showHalf) imgB.src = urls[pageIdx + 1];
    fitFrame();
    updateCounter();
  }
  function pageNext() {
    if (s.halfTurn && !half && pageIdx < n - 1) half = true;
    else if (pageIdx < n - 1) { pageIdx++; half = false; }
    else return flashEnd();
    renderPaged(); savePos();
  }
  function pagePrev() {
    if (half) half = false;
    else if (pageIdx > 0) pageIdx--;
    else return flashEnd();
    renderPaged(); savePos();
  }

  function flashEnd() {
    root.classList.remove('bump'); void root.offsetWidth; root.classList.add('bump');
  }

  // ---------- bediening ----------
  function next() { if (s.mode === 'page') pageNext(); else scrollNext(1); }
  function prev() { if (s.mode === 'page') pagePrev(); else scrollNext(-1); }

  let barTimer;
  function keepBar() { root.classList.add('bar-on'); clearTimeout(barTimer); barTimer = setTimeout(() => root.classList.remove('bar-on'), 3500); }
  function toggleBar() { if (root.classList.contains('bar-on')) { root.classList.remove('bar-on'); clearTimeout(barTimer); } else keepBar(); }

  let down = null;
  root.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.v-bar, .v-metro, .v-edit')) return;
    down = { x: e.clientX, y: e.clientY, t: performance.now(), st: scrollBox.scrollTop };
  });
  root.addEventListener('pointerup', (e) => {
    if (!down || e.target.closest('.v-bar, .v-metro, .v-edit')) { down = null; return; }
    const dx = e.clientX - down.x, dy = e.clientY - down.y, dt = performance.now() - down.t;
    const scrolled = Math.abs(scrollBox.scrollTop - down.st) > 4;
    down = null;
    if (s.mode === 'page' && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { dx < 0 ? next() : prev(); return; }
    if (Math.hypot(dx, dy) > 12 || dt > 600 || scrolled) return;
    const r = root.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    if (editMode) return editTap(e);
    if (fy < 0.15 && fx > 0.25 && fx < 0.75) return toggleBar();
    if (fx < s.backZone) prev(); else next();
  });
  root.addEventListener('pointercancel', () => { down = null; });

  const onKey = (e) => {
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(e.key)) { e.preventDefault(); next(); }
    else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); prev(); }
    else if (e.key === 'Escape' && !document.fullscreenElement) exit();
  };
  window.addEventListener('keydown', onKey);

  // ---------- positie onthouden + paginateller ----------
  function updateCounter() {
    const i = currentPage();
    const txt = `${i + 1} / ${n}`;
    counter.textContent = txt;
    pageBadge.textContent = s.mode === 'page' && half ? `${i + 1}–${i + 2} / ${n}` : txt;
  }
  let posTimer;
  function savePos() {
    clearTimeout(posTimer);
    posTimer = setTimeout(() => onPosition?.({ page: currentPage() }), 400);
  }
  scrollBox.addEventListener('scroll', () => { if (s.mode === 'scroll') { updateCounter(); savePos(); } }, { passive: true });

  const ro = new ResizeObserver(() => { if (s.mode === 'page') fitFrame(); else keepPosition(layoutContinuous); });
  ro.observe(pagedBox);
  ro.observe(scrollBox);

  // ---------- scherm aan houden ----------
  let lock = null;
  async function acquireLock() {
    try { if ('wakeLock' in navigator && active) lock = await navigator.wakeLock.request('screen'); } catch { /* niet erg */ }
  }
  const onVis = () => { if (document.visibilityState === 'visible') acquireLock(); };
  document.addEventListener('visibilitychange', onVis);
  acquireLock();

  // Scherm in de gekozen stand zetten. Kan alleen in volledig scherm; lukt het niet, dan blijft het zoals het is.
  async function applyOrientation() {
    if (!active || s.orient === 'auto' || !screen.orientation?.lock) return;
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' });
      await screen.orientation.lock(s.orient);
    } catch { /* telefoon staat het niet toe: niet erg */ }
  }
  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }

  function exit() {
    if (!active) return;
    active = false;
    onPosition?.({ page: currentPage() });
    window.removeEventListener('keydown', onKey);
    document.removeEventListener('visibilitychange', onVis);
    ro.disconnect();
    gest?.stop(); gest = null;
    metro.close();
    clearTimeout(barTimer); clearTimeout(posTimer);
    lock?.release?.().catch(() => {});
    try { screen.orientation?.unlock?.(); } catch { /* niet erg */ }
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    root.remove();
    document.body.classList.remove('playing');
    onExit?.();
  }

  // ---------- sprongen instellen ----------
  function syncEditBanner() {
    editText.textContent = pendingJump
      ? `Tik nu op de regel waar je naartoe gaat (${JUMP_TYPES[pendingJump.type].name}).`
      : 'Tik op de regel waar het teken staat (herhaalteken, D.C., D.S., Coda of Fine).';
    followBtn.textContent = s.useJumps ? 'Sprongen volgen: aan' : 'Sprongen volgen: uit';
  }
  function setEditMode(on) {
    // de regel die bovenaan staat blijft bovenaan
    const topLine = slots[Math.min(slots.length - 1, slotIndex())]?.line ?? 0;
    editMode = on; pendingJump = null;
    editBanner.hidden = !on;
    root.classList.toggle('editing', on);
    if (on) root.classList.remove('bar-on');
    syncEditBanner();
    buildSlots(); layoutSlots();
    const k = Math.max(0, slots.findIndex((x) => x.line === topLine));
    scrollBox.scrollTop = k * slotH;
    updateCounter();
  }
  function saveJumps(list) {
    piece.jumps = list;
    onJumps?.(list);
    const top = scrollBox.scrollTop;
    buildSlots(); layoutSlots();
    scrollBox.scrollTop = top;
  }
  async function editTap(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('.v-slot');
    const k = slots.findIndex((x) => x.el === el);
    if (k < 0) return;
    const line = slots[k].line;
    const lines = lineList(pages);
    const ref = { page: lines[line].page, sys: lines[line].sys };
    if (pendingJump) {
      const j = { ...pendingJump, to: ref };
      pendingJump = null; syncEditBanner();
      saveJumps([...(piece.jumps || []), j]);
      toast('Sprong opgeslagen');
      return;
    }
    const here = (piece.jumps || []).filter((j) => lineIndex(lines, j.from) === line);
    const choice = await actionSheet(`Regel ${line + 1}: wat staat er aan het eind?`, [
      { label: '↩ Herhaling / D.C. / D.S. (terug)', value: 'back' },
      { label: '→ Naar Coda (vooruit, 2e keer)', value: 'coda' },
      { label: '■ Fine (einde, 2e keer)', value: 'fine' },
      ...(here.length ? [{ label: '🗑 Sprong(en) op deze regel weghalen', value: 'del', danger: true }] : []),
    ]);
    if (!choice) return;
    if (choice === 'del') { saveJumps((piece.jumps || []).filter((j) => !here.includes(j))); toast('Weggehaald'); return; }
    const j = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), type: choice, from: ref };
    if (JUMP_TYPES[choice].needsTarget) {
      pendingJump = j; syncEditBanner();
      const top = scrollBox.scrollTop; buildSlots(); layoutSlots(); scrollBox.scrollTop = top;
      return;
    }
    saveJumps([...(piece.jumps || []), j]);
    toast('Fine opgeslagen');
  }

  // ---------- omslaan zonder handen ----------
  let gest = null, gestToken = 0;
  async function syncGestures() {
    gestBtn.textContent = s.gestures === 'turn' ? '🙂 Kijken: aan' : '🙂 Kijken: uit';
    gest?.stop(); gest = null;
    const my = ++gestToken;
    if (s.gestures === 'off' || !active) { camDot.hidden = true; return; }
    camDot.hidden = false; camDot.dataset.state = 'laden'; camDot.title = 'Camera wordt gestart…';
    const g = await startGestures({
      mode: s.gestures, sensitivity: s.gestureSens, flip: s.gestureFlip, calib: s.gestureCalib,
      onGesture: (dir) => {
        if (!active) return;
        camDot.dataset.flash = dir; setTimeout(() => { delete camDot.dataset.flash; }, 400);
        dir === 'next' ? next() : prev();
      },
      onStatus: (state, msg) => {
        camDot.dataset.state = state;
        camDot.title = msg || (state === 'ok' ? 'Gezicht gevonden' : state === 'geen-gezicht' ? 'Geen gezicht in beeld' : '');
        if (state === 'fout') { camDot.textContent = '!'; keepBar(); showMsg(msg); }
      },
    });
    if (my !== gestToken || !active) g.stop(); else gest = g;
  }
  function showMsg(text) {
    const m = h('div', { class: 'v-msg' }, text);
    root.append(m);
    setTimeout(() => m.remove(), 5000);
  }

  // ---------- start ----------
  // meteen volledig scherm (statusbalk en navigatiebalk weg) voor zoveel mogelijk ruimte
  // en meteen in de gekozen stand (standaard liggend)
  syncOrient();
  if (s.orient !== 'auto') applyOrientation();
  else if (!document.fullscreenElement) document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  syncMode();
  if (s.mode === 'scroll') {
    // de afmetingen staan al vast (layoutScroll), dus meteen naar de juiste bladzijde
    scrollToPage(pageIdx, false);
    updateCounter();
  }
  keepBar();
  syncGestures();

  return { exit, next, prev };
}
