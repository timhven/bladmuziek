// Vindt de "regels" (notenbalk-systemen) op een bladzijde, zodat de leesweergave
// precies per regel kan opschuiven en kan inzoomen op het deel met noten.
//
// Werkwijze:
//  1. De bladzijde wordt in smalle verticale stroken verdeeld. Binnen een smalle strook
//     lopen notenbalklijnen ook bij een scheve of bolle foto vrijwel horizontaal.
//  2. Per strook zoeken we groepjes van ~5 lijnen met gelijke tussenafstand (= notenbalk).
//  3. Notenbalken uit alle stroken worden samengevoegd.
//  4. Balken die aan de linkerkant met een verticale lijn/accolade verbonden zijn, vormen
//     samen één regel (piano: rechter- en linkerhand). Alleen het begin van de balk telt,
//     zodat potloodstreepjes midden op de bladzijde niet meetellen.
import { makeCanvas, loadImage } from './imaging.js';

export const LAYOUT_VERSION = 8;
const WORK_W = 1400;   // werkbreedte: breed genoeg dat ook dunne lijnen uit digitale PDF's zichtbaar blijven
const STRIPS = 10;

function binarize(img) {
  const sw = img.width || img.naturalWidth, sh = img.height || img.naturalHeight;
  const W = WORK_W, H = Math.max(10, Math.round(sh * WORK_W / sw));
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  const dark = new Uint8Array(W * H);
  for (let i = 0, j = 0; j < dark.length; i += 4, j++) dark[j] = (d[i] + d[i + 1] + d[i + 2]) < 3 * 200 ? 1 : 0;
  return { dark, W, H };
}

// Notenbalken binnen één strook [x0, x1)
function stavesInStrip(dark, W, H, x0, x1) {
  const sw = x1 - x0;
  // dekking per rij; een dunne lijn die over twee pixelrijen valt telt als één lijn
  const cov = new Float32Array(H);
  for (let y = 0; y < H - 1; y++) {
    let n = 0;
    for (let x = x0; x < x1; x++) n += dark[y * W + x] | dark[(y + 1) * W + x];
    cov[y] = n / sw;
  }
  const lines = [];
  let y = 0;
  while (y < H) {
    if (cov[y] >= 0.6) {
      let y1 = y, best = y;
      while (y1 + 1 < H && cov[y1 + 1] >= 0.6) { y1++; if (cov[y1] > cov[best]) best = y1; }
      if (y1 - y <= 8) lines.push(best + 0.5); // dikke balken (waardestrepen) overslaan
      y = y1 + 1;
    } else y++;
  }
  // groepjes van 4-6 lijnen met regelmatige afstand
  const staves = [];
  let i = 0;
  while (i < lines.length) {
    let best = null;
    for (let k = 4; k >= 3; k--) { // k = aantal tussenruimtes (5 of 4 lijnen)
      if (i + k >= lines.length) continue;
      const gaps = [];
      for (let j = i; j < i + k; j++) gaps.push(lines[j + 1] - lines[j]);
      const mn = Math.min(...gaps), mx = Math.max(...gaps);
      if (mn >= 3 && mx <= mn * 1.45 && mx <= 56) { best = { top: lines[i], bottom: lines[i + k], sp: (lines[i + k] - lines[i]) / k }; break; }
    }
    if (best) {
      // een 4-lijn-treffer uitbreiden als de 5e lijn er (bijna) ook is
      staves.push(best);
      while (i < lines.length && lines[i] <= best.bottom + 0.5) i++;
    } else i++;
  }
  return staves;
}

export function detectLayout(img) {
  const { dark, W, H } = binarize(img);

  // 1-2. per strook
  const all = [];
  const m0 = Math.round(W * 0.04), m1 = Math.round(W * 0.96);
  const sw = (m1 - m0) / STRIPS;
  for (let s = 0; s < STRIPS; s++) {
    const x0 = Math.round(m0 + s * sw), x1 = Math.round(m0 + (s + 1) * sw);
    for (const st of stavesInStrip(dark, W, H, x0, x1)) all.push({ ...st, strip: s });
  }
  if (!all.length) return { systems: [], left: 0, right: 1, firstStaff: null };

  // 3. samenvoegen: notenbalken op (bijna) dezelfde hoogte zijn dezelfde balk
  all.sort((a, b) => (a.top + a.bottom) - (b.top + b.bottom));
  const clusters = [];
  for (const st of all) {
    const mid = (st.top + st.bottom) / 2;
    const c = clusters[clusters.length - 1];
    if (c && Math.abs(mid - c.mid) < st.sp * 3) {
      c.items.push(st);
      c.mid = c.items.reduce((a, b) => a + (b.top + b.bottom) / 2, 0) / c.items.length;
    } else clusters.push({ mid, items: [st] });
  }
  const minStrips = Math.max(2, Math.round(STRIPS * 0.3));
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
  const staves = clusters
    .filter((c) => new Set(c.items.map((x) => x.strip)).size >= minStrips)
    .map((c) => {
      // uitschieters negeren: een strook die een veel te hoge "notenbalk" meet (bijv. door een balk
      // of waardestreep tussen twee notenbalken) mag het geheel niet verstoren
      const hMed = median(c.items.map((x) => x.bottom - x.top));
      const midMed = median(c.items.map((x) => (x.top + x.bottom) / 2));
      const ok = c.items.filter((x) => x.bottom - x.top <= hMed * 1.3 && Math.abs((x.top + x.bottom) / 2 - midMed) <= x.sp * 1.5);
      const items = ok.length ? ok : c.items;
      return {
        top: Math.min(...items.map((x) => x.top)),
        bottom: Math.max(...items.map((x) => x.bottom)),
        sp: items.reduce((a, b) => a + b.sp, 0) / items.length,
        sL: Math.min(...items.map((x) => x.strip)),
        sR: Math.max(...items.map((x) => x.strip)),
      };
    });
  if (!staves.length) return { systems: [], left: 0, right: 1, firstStaff: null };

  // linker- en rechterkant van de notenbalken
  const extent = (st) => {
    const y0 = Math.max(0, Math.floor(st.top - 1)), y1 = Math.min(H - 1, Math.ceil(st.bottom + 1));
    const colHas = (x) => { let n = 0; for (let y = y0; y <= y1; y++) n += dark[y * W + x]; return n >= 3; };
    // vanaf de buitenste strook waarin de balk gevonden is verder naar buiten lopen
    // zolang de lijnen doorgaan (kleine onderbrekingen toegestaan)
    const xL = Math.round(m0 + (st.sL + 0.5) * sw), xR = Math.round(m0 + (st.sR + 0.5) * sw);
    let l = xL, r = xR, miss = 0;
    for (let x = xL; x >= 0; x--) { if (colHas(x)) { l = x; miss = 0; } else if (++miss > 17) break; }
    miss = 0;
    for (let x = xR; x < W; x++) { if (colHas(x)) { r = x; miss = 0; } else if (++miss > 17) break; }
    return { l, r };
  };
  for (const st of staves) Object.assign(st, extent(st));

  // 4. verbonden aan de linkerkant?
  const connected = (a, b) => {
    const y0 = Math.ceil(a.bottom + 2), y1 = Math.floor(b.top - 2);
    if (y1 <= y0) return true;
    if (y1 - y0 > Math.max(a.sp, b.sp) * 14) return false; // te ver uit elkaar
    const left = Math.min(a.l, b.l);
    const xa = Math.max(0, left - Math.round(W * 0.035)), xb = Math.min(W - 1, left + Math.round(W * 0.012));
    for (let x = xa; x <= xb; x++) {
      let n = 0;
      for (let y = y0; y <= y1; y++) n += dark[y * W + x] | dark[y * W + Math.min(W - 1, x + 1)];
      if (n >= (y1 - y0 + 1) * 0.85) return true;
    }
    return false;
  };
  const groups = [];
  const spAll = staves.reduce((a, b) => a + b.sp, 0) / staves.length;
  const start = (st) => ({ top: st.top, bottom: st.bottom, n: 1, l: st.l, r: st.r });
  let g = start(staves[0]);
  for (let i = 1; i < staves.length; i++) {
    if (connected(staves[i - 1], staves[i])) {
      g.bottom = staves[i].bottom; g.n++;
      g.l = Math.min(g.l, staves[i].l); g.r = Math.max(g.r, staves[i].r);
    } else { groups.push(g); g = start(staves[i]); }
  }
  groups.push(g);

  // Vangnet: zijn de meeste regels paren (piano) maar staan er nog losse balken tussen?
  // Twee losse balken vlak onder elkaar, met een tussenruimte zoals binnen de andere paren, horen samen.
  const pairs = groups.filter((x) => x.n === 2);
  if (pairs.length >= 1) {
    const innerGap = pairs.map((x) => {
      const inPair = staves.filter((s) => s.top >= x.top - 1 && s.bottom <= x.bottom + 1);
      return inPair.length === 2 ? inPair[1].top - inPair[0].bottom : null;
    }).filter((v) => v != null);
    const outerGap = [];
    for (let i = 1; i < groups.length; i++) outerGap.push(groups[i].top - groups[i - 1].bottom);
    const avg = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
    const inner = avg(innerGap), outerPairs = [];
    for (let i = 1; i < groups.length; i++) if (groups[i].n === 2 || groups[i - 1].n === 2) outerPairs.push(groups[i].top - groups[i - 1].bottom);
    const limit = (inner + (outerPairs.length ? avg(outerPairs) : inner * 2)) / 2;
    for (let i = 0; i < groups.length - 1; i++) {
      const a = groups[i], b = groups[i + 1];
      if (a.n === 1 && b.n === 1 && b.top - a.bottom <= limit) {
        groups.splice(i, 2, { top: a.top, bottom: b.bottom, n: 2, l: Math.min(a.l, b.l), r: Math.max(a.r, b.r) });
      }
    }
  }

  // Vangnet voor piano: werd niets verbonden maar zijn het paren? Dan per twee samenvoegen.
  let systems = groups;
  if (groups.every((x) => x.n === 1) && staves.length >= 4 && staves.length % 2 === 0) {
    const gaps = [];
    for (let i = 1; i < staves.length; i++) gaps.push(staves[i].top - staves[i - 1].bottom);
    const inner = gaps.filter((_, i) => i % 2 === 0), outer = gaps.filter((_, i) => i % 2 === 1);
    const avg = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
    if (outer.length && avg(inner) < avg(outer) * 0.85) {
      systems = [];
      for (let i = 0; i < staves.length; i += 2) {
        systems.push({ top: staves[i].top, bottom: staves[i + 1].bottom, n: 2,
          l: Math.min(staves[i].l, staves[i + 1].l), r: Math.max(staves[i].r, staves[i + 1].r) });
      }
    }
  }

  // Grenzen halverwege de witruimte (noten boven/onder de balk komen zo mee)
  const out = systems.map((x, i) => {
    const prevB = i > 0 ? systems[i - 1].bottom : null;
    const nextT = i < systems.length - 1 ? systems[i + 1].top : null;
    // boven de eerste en onder de laatste regel: ruimte voor noten met hulplijnen en vingerzetting, maar niet voor voetnoten
    const half = Math.min(80, (x.bottom - x.top) * 0.45, spAll * 5);
    return {
      top: prevB != null ? (prevB + x.top) / 2 : Math.max(0, x.top - half),
      bottom: nextT != null ? (x.bottom + nextT) / 2 : Math.min(H, x.bottom + half),
    };
  });

  // Per regel het kleinste kader om alle inkt (noten, vingerzetting, bogen) heen,
  // zodat de leesweergave elke regel zo groot mogelijk kan tonen.
  const tight = out.map((x, i) => {
    const sys = systems[i];
    const xl = Math.max(0, Math.round(sys.l - W * 0.035)), xr = Math.min(W - 1, Math.round(sys.r + W * 0.012));
    // hooguit ~6 lijnafstanden boven/onder de balk zoeken (vingerzetting, 8va, hulplijnen),
    // zodat titels of tempo-aanduidingen verderop niet meekomen
    const y0 = Math.max(0, Math.floor(Math.max(x.top, sys.top - spAll * 6)));
    const y1 = Math.min(H - 1, Math.ceil(Math.min(x.bottom, sys.bottom + spAll * 6)));
    const minInk = 2;
    const rowInk = (y) => { let n = 0; for (let xx = xl; xx <= xr; xx++) n += dark[y * W + xx]; return n; };
    // Vanaf de notenbalk naar buiten lopen zolang er inkt is; bij een witte strook van
    // meer dan ~1 lijnafstand stoppen (daarna komt tekst zoals een voetnoot of titel).
    const maxGap = Math.max(3, Math.round(spAll * 0.9));
    let it = sys.top, ib = sys.bottom, gap = 0;
    for (let y = Math.floor(sys.top) - 1; y >= y0; y--) {
      if (rowInk(y) >= minInk) { it = y; gap = 0; } else if (++gap > maxGap) break;
    }
    gap = 0;
    for (let y = Math.ceil(sys.bottom) + 1; y <= y1; y++) {
      if (rowInk(y) >= minInk) { ib = y; gap = 0; } else if (++gap > maxGap) break;
    }
    // een klein randje laten
    const pad = spAll * 0.6;
    return { inkTop: Math.max(y0, it - pad) / H, inkBottom: Math.min(y1, ib + pad) / H, l: xl / W, r: (xr + 1) / W };
  });

  const ls = staves.map((s) => s.l).sort((a, b) => a - b), rs = staves.map((s) => s.r).sort((a, b) => a - b);
  const left = ls[Math.floor(ls.length * 0.2)], right = rs[Math.floor(rs.length * 0.8)];
  return {
    systems: out.map((x, i) => ({ top: x.top / H, bottom: x.bottom / H, ...tight[i] })),
    left: Math.max(0, (left - W * 0.035) / W),       // ruimte voor accolade en sleutel links
    right: Math.min(1, (right + W * 0.015) / W),
    firstStaff: staves[0].top / H,
    staves: staves.map((s) => ({ top: s.top / H, bottom: s.bottom / H, l: s.l / W, r: s.r / W })),
  };
}

// Zet de herkende indeling op een bladzijde-record
export function applyLayout(pg, img) {
  try {
    const L = detectLayout(img);
    pg.systems = L.systems;
    pg.xr = { left: L.left, right: L.right };
    pg.firstStaff = L.firstStaff;
  } catch {
    pg.systems = []; pg.xr = { left: 0, right: 1 }; pg.firstStaff = null;
  }
  pg.layoutV = LAYOUT_VERSION;
  return pg;
}

// Oude naam, voor bestaande code
export function detectSystems(img) {
  return detectLayout(img).systems;
}

export async function detectLayoutFromBlob(blob) {
  return detectLayout(await loadImage(blob));
}
