// Beeldbewerking voor scans: bladzijde vinden, recht trekken, schaduw weghalen.
// Alles zonder externe bibliotheken, zodat het offline werkt.

const ORIGINAL_MAX = 2400;   // langste zijde van de bewaarde originele foto
const OUTPUT_MAX_W = 1800;   // breedte van de bewerkte bladzijde
const THUMB_W = 360;

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const im = new Image();
    im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Kon de afbeelding niet openen')); };
    im.src = url;
  });
}

export function canvasToBlob(canvas, type = 'image/webp', quality = 0.85) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Opslaan van afbeelding mislukt'))), type, quality);
  });
}

// Foto inladen en verkleinen tot een werkbaar formaat (draaiing uit de camera wordt door de browser toegepast).
export async function fileToCanvas(blob, maxSide = ORIGINAL_MAX) {
  const im = await loadImage(blob);
  const s = Math.min(1, maxSide / Math.max(im.naturalWidth, im.naturalHeight));
  const c = makeCanvas(im.naturalWidth * s, im.naturalHeight * s);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(im, 0, 0, c.width, c.height);
  return c;
}

export function rotateCanvas90(canvas) {
  const c = makeCanvas(canvas.height, canvas.width);
  const ctx = c.getContext('2d');
  ctx.translate(c.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(canvas, 0, 0);
  return c;
}

// Punt (x,y) mee laten draaien bij 90° rechtsom; h = oude hoogte
export function rotatePoint90(p, oldH) {
  return { x: oldH - p.y, y: p.x };
}

// Zet vier punten in de volgorde: linksboven, rechtsboven, rechtsonder, linksonder
export function orderCorners(pts) {
  const bySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
  const tl = bySum[0], br = bySum[3];
  const rest = [bySum[1], bySum[2]];
  const tr = rest[0].x - rest[0].y > rest[1].x - rest[1].y ? rest[0] : rest[1];
  const bl = tr === rest[0] ? rest[1] : rest[0];
  return [tl, tr, br, bl];
}

export function fullCorners(w, h, inset = 0) {
  const ix = w * inset, iy = h * inset;
  return [{ x: ix, y: iy }, { x: w - ix, y: iy }, { x: w - ix, y: h - iy }, { x: ix, y: h - iy }];
}

function toGray(imgData) {
  const d = imgData.data;
  const g = new Uint8ClampedArray(d.length / 4);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  return g;
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0, n = 0;
    for (let x = -r; x < w + r; x++) {
      if (x + r < w) { acc += src[y * w + x + r]; n++; }
      if (x - r - 1 >= 0) { acc -= src[y * w + x - r - 1]; n--; }
      if (x >= 0 && x < w) tmp[y * w + x] = acc / n;
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0, n = 0;
    for (let y = -r; y < h + r; y++) {
      if (y + r < h) { acc += tmp[(y + r) * w + x]; n++; }
      if (y - r - 1 >= 0) { acc -= tmp[(y - r - 1) * w + x]; n--; }
      if (y >= 0 && y < h) out[y * w + x] = acc / n;
    }
  }
  return out;
}

function otsu(gray) {
  const hist = new Array(256).fill(0);
  for (const v of gray) hist[v]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

// Zoekt het grootste lichte vlak (het papier) en geeft de vier hoeken terug.
export function detectCorners(canvas) {
  const W = canvas.width, H = canvas.height;
  const s = Math.min(1, 420 / Math.max(W, H));
  const w = Math.max(8, Math.round(W * s)), h = Math.max(8, Math.round(H * s));
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  let gray = toGray(ctx.getImageData(0, 0, w, h));
  // flink vervagen zodat de noten "oplossen" in het papier
  gray = boxBlur(gray, w, h, Math.max(2, Math.round(Math.min(w, h) / 60)));
  const thr = otsu(gray);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = gray[i] > thr ? 1 : 0;

  // grootste samenhangende lichte vlak
  const label = new Int32Array(w * h);
  const queue = new Int32Array(w * h);
  let bestLabel = 0, bestSize = 0, cur = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || label[i]) continue;
    cur++;
    let head = 0, tail = 0, size = 0;
    queue[tail++] = i; label[i] = cur;
    while (head < tail) {
      const p = queue[head++]; size++;
      const x = p % w, y = (p / w) | 0;
      if (x > 0 && mask[p - 1] && !label[p - 1]) { label[p - 1] = cur; queue[tail++] = p - 1; }
      if (x < w - 1 && mask[p + 1] && !label[p + 1]) { label[p + 1] = cur; queue[tail++] = p + 1; }
      if (y > 0 && mask[p - w] && !label[p - w]) { label[p - w] = cur; queue[tail++] = p - w; }
      if (y < h - 1 && mask[p + w] && !label[p + w]) { label[p + w] = cur; queue[tail++] = p + w; }
    }
    if (size > bestSize) { bestSize = size; bestLabel = cur; }
  }
  if (bestSize < 0.12 * w * h) return { corners: fullCorners(W, H, 0.03), found: false };

  let tl, tr, br, bl;
  let mSum = Infinity, MSum = -Infinity, mDiff = Infinity, MDiff = -Infinity;
  for (let i = 0; i < label.length; i++) {
    if (label[i] !== bestLabel) continue;
    const x = i % w, y = (i / w) | 0;
    const sm = x + y, df = x - y;
    if (sm < mSum) { mSum = sm; tl = { x, y }; }
    if (sm > MSum) { MSum = sm; br = { x, y }; }
    if (df > MDiff) { MDiff = df; tr = { x, y }; }
    if (df < mDiff) { mDiff = df; bl = { x, y }; }
  }
  const back = (p) => ({ x: Math.min(W, Math.max(0, (p.x + 0.5) / s)), y: Math.min(H, Math.max(0, (p.y + 0.5) / s)) });
  const corners = [tl, tr, br, bl].map(back);
  // Vlak moet een redelijke vierhoek zijn
  if (polyArea(corners) < 0.1 * W * H) return { corners: fullCorners(W, H, 0.03), found: false };
  return { corners, found: true };
}

export function polyArea(p) {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i].x * q.y - q.x * p[i].y;
  }
  return Math.abs(a) / 2;
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Homografie die doelpunten (rechthoek) afbeeldt op bronpunten (foto)
function homography(dst, src) {
  const A = [], B = [];
  for (let i = 0; i < 4; i++) {
    const { x: u, y: v } = dst[i], { x, y } = src[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); B.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); B.push(y);
  }
  // Gauss-eliminatie
  for (let c = 0; c < 8; c++) {
    let piv = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]]; [B[c], B[piv]] = [B[piv], B[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      B[r] -= f * B[c];
    }
  }
  const hm = B.map((b, i) => b / A[i][i]);
  return [...hm, 1];
}

// Trekt de bladzijde recht en maakt hem (optioneel) schoon wit/zwart.
export function warpAndEnhance(srcCanvas, corners, { enhance = true, maxW = OUTPUT_MAX_W } = {}) {
  const [tl, tr, br, bl] = corners;
  let W = Math.max(dist(tl, tr), dist(bl, br));
  let H = Math.max(dist(tl, bl), dist(tr, br));
  const s = Math.min(maxW / W, 1.25);
  W = Math.max(16, Math.round(W * s)); H = Math.max(16, Math.round(H * s));

  const sw = srcCanvas.width, sh = srcCanvas.height;
  const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
  const src = toGray(sctx.getImageData(0, 0, sw, sh));
  const m = homography(
    [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }],
    [tl, tr, br, bl]
  );

  const out = new Uint8ClampedArray(W * H);
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const den = m[6] * u + m[7] * v + 1;
      let x = (m[0] * u + m[1] * v + m[2]) / den;
      let y = (m[3] * u + m[4] * v + m[5]) / den;
      if (x < 0) x = 0; else if (x > sw - 1.001) x = sw - 1.001;
      if (y < 0) y = 0; else if (y > sh - 1.001) y = sh - 1.001;
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
      const i = y0 * sw + x0;
      const a = src[i] + (src[i + 1] - src[i]) * fx;
      const b = src[i + sw] + (src[i + sw + 1] - src[i + sw]) * fx;
      out[v * W + u] = a + (b - a) * fy;
    }
  }

  if (enhance) cleanUp(out, W, H);

  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(W, H);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) {
    id.data[i] = id.data[i + 1] = id.data[i + 2] = out[j]; id.data[i + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

// Haalt schaduwen en grijze ondergrond weg: deelt door een geschatte achtergrond.
function cleanUp(g, W, H) {
  const f = 16;
  const w = Math.max(4, Math.round(W / f)), h = Math.max(4, Math.round(H / f));
  // verkleinen door blokgemiddelde van de lichtste waarden
  let small = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * W / w), x1 = Math.floor((x + 1) * W / w);
      const y0 = Math.floor(y * H / h), y1 = Math.floor((y + 1) * H / h);
      let mx = 0;
      for (let yy = y0; yy < y1; yy += 2) for (let xx = x0; xx < x1; xx += 2) { const v = g[yy * W + xx]; if (v > mx) mx = v; }
      small[y * w + x] = mx;
    }
  }
  // inkt wegpoetsen (max-filter) en daarna glad maken
  for (let pass = 0; pass < 2; pass++) {
    const t = new Uint8ClampedArray(small.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let mx = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy)), xx = Math.min(w - 1, Math.max(0, x + dx));
        const v = small[yy * w + xx]; if (v > mx) mx = v;
      }
      t[y * w + x] = mx;
    }
    small = t;
  }
  small = boxBlur(small, w, h, 2);
  // terug opschalen (bilineair) en normaliseren
  const lo = 70, hi = 215;
  for (let y = 0; y < H; y++) {
    const sy = Math.min(h - 1.001, Math.max(0, (y + 0.5) / H * h - 0.5));
    const y0 = sy | 0, fy = sy - y0;
    for (let x = 0; x < W; x++) {
      const sx = Math.min(w - 1.001, Math.max(0, (x + 0.5) / W * w - 0.5));
      const x0 = sx | 0, fx = sx - x0;
      const i = y0 * w + x0;
      const a = small[i] + (small[i + 1] - small[i]) * fx;
      const b = small[i + w] + (small[i + w + 1] - small[i + w]) * fx;
      const bg = Math.max(40, a + (b - a) * fy);
      let v = (g[y * W + x] / bg) * 255;
      v = (v - lo) * 255 / (hi - lo);
      g[y * W + x] = v; // Uint8ClampedArray klemt zelf tussen 0 en 255
    }
  }
}

// Recht trekken in kleur (voor de voorkant / het titelblad)
export function warpColor(srcCanvas, corners, maxW = 800) {
  const [tl, tr, br, bl] = corners;
  let W = Math.max(dist(tl, tr), dist(bl, br));
  let H = Math.max(dist(tl, bl), dist(tr, br));
  const s = Math.min(maxW / W, 1);
  W = Math.max(16, Math.round(W * s)); H = Math.max(16, Math.round(H * s));
  const sw = srcCanvas.width, sh = srcCanvas.height;
  const src = srcCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
  const m = homography([{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }], [tl, tr, br, bl]);
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  const out = ctx.createImageData(W, H);
  const o = out.data;
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const den = m[6] * u + m[7] * v + 1;
      let x = (m[0] * u + m[1] * v + m[2]) / den;
      let y = (m[3] * u + m[4] * v + m[5]) / den;
      if (x < 0) x = 0; else if (x > sw - 1.001) x = sw - 1.001;
      if (y < 0) y = 0; else if (y > sh - 1.001) y = sh - 1.001;
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
      const i = (y0 * sw + x0) * 4, j = (v * W + u) * 4;
      for (let k = 0; k < 3; k++) {
        const a = src[i + k] + (src[i + 4 + k] - src[i + k]) * fx;
        const b = src[i + sw * 4 + k] + (src[i + sw * 4 + 4 + k] - src[i + sw * 4 + k]) * fx;
        o[j + k] = a + (b - a) * fy;
      }
      o[j + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  return c;
}

export function makeThumb(canvas, w = THUMB_W) {
  const s = w / canvas.width;
  const c = makeCanvas(w, canvas.height * s);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}

// ---------- PDF ----------
const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
let pdfjsPromise;
function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = PDFJS + 'pdf.min.js';
      s.onload = () => {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js';
        resolve(window.pdfjsLib);
      };
      s.onerror = () => { pdfjsPromise = null; reject(new Error('PDF-lezer kon niet worden geladen (geen internet?)')); };
      document.head.append(s);
    });
  }
  return pdfjsPromise;
}

// Geeft per PDF-pagina een canvas terug via de callback
export async function pdfToCanvases(file, onPage) {
  const pdfjsLib = await loadPdfJs();
  const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: OUTPUT_MAX_W / vp1.width });
    const c = makeCanvas(vp.width, vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    await onPage(c, n, pdf.numPages);
  }
}
