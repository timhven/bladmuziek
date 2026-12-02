// Leest titel en componist van de bovenkant van de eerste bladzijde (tekstherkenning op de telefoon zelf).
// De eerste keer worden de taalbestanden gedownload (~10 MB); daarna staan ze bewaard.
import { makeCanvas } from './imaging.js';

const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
let workerPromise;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Tekstherkenning kon niet worden geladen (geen internet?)'));
    document.head.append(s);
  });
}

function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      if (!window.Tesseract) await loadScript(TESSERACT);
      return window.Tesseract.createWorker(['eng', 'deu', 'fra', 'ita']);
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

const letters = (s) => (s.match(/\p{L}/gu) || []).length;

function median(arr) {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y);
  return a[a.length >> 1];
}

function tidy(s) {
  s = s.replace(/\s+/g, ' ').replace(/^[^\p{L}\d]+|[^\p{L}\d.)]+$/gu, '').trim();
  // HOOFDLETTERS → Gewone Schrijfwijze
  if (letters(s) > 3 && s === s.toUpperCase()) {
    s = s.toLowerCase().replace(/(^|[\s\-'(])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
    s = s.replace(/\b(Van|Von|De|Der|Di|Da|Nr|Op)\b/g, (w) => w.toLowerCase());
  }
  return s;
}

function tidyComposer(s) {
  return tidy(s
    .replace(/\(?\s*[*†]?\s*\d{4}\s*[-–—]\s*[†]?\s*\d{2,4}\s*\)?/g, '') // levensjaren
    .replace(/\b(Musik|Music|Musique|Musica|Komponiert|Composed)\s+(von|by|de|di)\b:?/gi, '')
    .replace(/^(von|by|de|di)\s+/i, ''));
}

/**
 * @param {HTMLCanvasElement} page  bewerkte (rechtgetrokken) eerste bladzijde
 * @returns {Promise<{title?: string, composer?: string}>}
 */
export async function readTitleAndComposer(page, { stopAt } = {}) {
  // alleen het stuk boven de eerste notenbalk bekijken (of de bovenste 30%): daar staan titel en componist
  const frac = stopAt > 0.04 && stopAt < 0.5 ? stopAt : 0.3;
  const H = Math.round(page.height * frac);
  const c = makeCanvas(page.width, H);
  c.getContext('2d').drawImage(page, 0, 0, page.width, H, 0, 0, page.width, H);

  const worker = await getWorker();
  const { data } = await worker.recognize(c);
  const W = c.width;

  // Tekstregels opknippen in losse stukken waar een grote tussenruimte zit.
  // (Herkenning plakt soms "Lento ..." links en "Frédéric Chopin" rechts aan elkaar.)
  const segments = [];
  for (const l of data.lines || []) {
    const words = (l.words || []).filter((w) => w.text.trim()).sort((a, b) => a.bbox.x0 - b.bbox.x0);
    if (!words.length) continue;
    const hMed = median(words.map((w) => w.bbox.y1 - w.bbox.y0)) || 20;
    let cur = [];
    const flush = () => {
      if (!cur.length) return;
      const text = cur.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim();
      const hs = cur.filter((w) => letters(w.text) >= 2).map((w) => w.bbox.y1 - w.bbox.y0);
      segments.push({
        text, conf: median(cur.map((w) => w.confidence)),
        x0: Math.min(...cur.map((w) => w.bbox.x0)), x1: Math.max(...cur.map((w) => w.bbox.x1)),
        y0: Math.min(...cur.map((w) => w.bbox.y0)), size: median(hs) || hMed,
      });
      cur = [];
    };
    for (const w of words) {
      if (cur.length && w.bbox.x0 - cur[cur.length - 1].bbox.x1 > hMed * 2.5) flush();
      cur.push(w);
    }
    flush();
  }
  const lines = segments.filter((l) => {
    const n = letters(l.text);
    // levensjaren en haakjes tellen niet mee als "rommel"
    const core = l.text.replace(/\(?\s*\d{4}\s*[-–—]\s*\d{2,4}\s*\)?/g, '').replace(/[\s().,'’-]/g, '');
    return l.conf >= 50 && n >= 3 && core.length > 0 && letters(core) / core.length >= 0.7;
  });
  if (!lines.length) return {};

  const isTempo = (t) => /^(allegr|andant|adagi|lent|largo|moderat|presto|vivace|grave|tempo|con |molto|poco|maestoso|cantabile|dolce|rubato|legato|cresc|dim|rit|rall|ped|sempre|\d)/i.test(t.replace(/^[^\p{L}\d]+/u, ''));
  const isOpus = (t) => /^(op\.?|opus|nr\.?|no\.?|bwv|kv|k\.|hob|d\.)\s*\d/i.test(t);
  const isAside = (t) => /^\(.*\)$/.test(t) || /^(arr|bearb|edited|ed\.|transcr|fingering|vingerzetting)/i.test(t);

  // Titel: bovenaan, ongeveer in het midden, de grootste letters
  const titleCand = lines.filter((l) => !isTempo(l.text) && !isOpus(l.text) && !isAside(l.text)
    && (l.x0 + l.x1) / 2 > W * 0.2 && (l.x0 + l.x1) / 2 < W * 0.8)
    .sort((a, b) => b.size - a.size);
  const title = titleCand[0];

  // Componist: rechts uitgelijnd (meestal rechtsboven de eerste notenbalk); de bovenste die geen bijzin tussen haakjes is
  const rest = lines.filter((l) => l !== title && !isTempo(l.text) && !isOpus(l.text) && !isAside(l.text));
  let composer = rest.filter((l) => l.x0 > W * 0.45 && l.x1 > W * 0.75).sort((a, b) => a.y0 - b.y0)[0];
  if (!composer) {
    composer = rest.find((l) => {
      const words = l.text.split(' ').filter(Boolean);
      return words.length >= 1 && words.length <= 4 && words.every((w) => /^[\p{Lu}][\p{L}.'-]*$/u.test(w) || /^(van|von|de|der|di|da)$/i.test(w));
    });
  }

  const out = {};
  if (title) out.title = tidy(title.text);
  if (composer) { const cmp = tidyComposer(composer.text); if (letters(cmp) >= 3) out.composer = cmp; }
  return out;
}
