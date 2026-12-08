// Omslaan zonder handen: gebaren herkennen via de voorcamera.
// Alles gebeurt op de telefoon zelf; er gaan geen camerabeelden het toestel af.
//
// Twee soorten gebaren:
//  - 'turn':  echt even naar rechts/links KIJKEN. We meten de kijkrichting = stand van het hoofd
//             plus de stand van de ogen. Beweeg je met je hele lijf mee maar blijf je lezen, dan
//             draaien je ogen terug naar de muziek en blijft de kijkrichting op de telefoon.
//  - 'mouth': mond kort opzij trekken.
// Beide worden afgesteld op jouw eigen gebaar (afstellen in het testscherm): de drempel ligt
// op een deel van jouw eigen uitslag, zodat ook een klein gebaar werkt.

const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// drempel als deel van jouw afgestelde uitslag (1 = net zo ver als bij het afstellen)
export const LEVELS = { laag: 0.72, normaal: 0.58, hoog: 0.45 };
const HOLD_MS = { turn: 230, mouth: 170 };  // zo lang moet het gebaar duren
const COOLDOWN_MS = 900;                     // minimale tijd tussen twee omslagen
const REARM_MS = 300;                        // eerst zo lang weer neutraal
const EYE_DEG = 30;                          // oogstand 1.0 ≈ 30 graden

// standaard-afstelling als je nog niet hebt afgesteld
export const DEFAULT_CALIB = {
  turn: { hs: -1, es: 1, base: 0, range: 28 },
  mouth: { ms: 1, base: 0, range: 0.35 },
};

let landmarkerPromise;
async function getLandmarker() {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const vision = await import(/* @vite-ignore */ `${MP}/vision_bundle.mjs`);
      const files = await vision.FilesetResolver.forVisionTasks(`${MP}/wasm`);
      const make = (delegate) => vision.FaceLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: MODEL, delegate },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      });
      try { return await make('GPU'); } catch { return await make('CPU'); }
    })().catch((e) => { landmarkerPromise = null; throw e; });
  }
  return landmarkerPromise;
}

// Ruwe metingen uit één camerabeeld: hoofddraaiing (graden), oogstand (-1..1), mond (-1..1)
export function measureRaw(result) {
  if (!result?.faceLandmarks?.[0]) return null;
  const cats = result.faceBlendshapes?.[0]?.categories || [];
  const b = (n) => cats.find((c) => c.categoryName === n)?.score || 0;
  const eyeRight = (b('eyeLookOutRight') + b('eyeLookInLeft')) / 2;
  const eyeLeft = (b('eyeLookOutLeft') + b('eyeLookInRight')) / 2;
  const m = result.facialTransformationMatrixes?.[0]?.data;
  let yaw = 0;
  if (m) yaw = Math.atan2(m[8], m[10]) * 180 / Math.PI;
  else {
    // terugval: neus ten opzichte van de zijkanten van het gezicht
    const lm = result.faceLandmarks[0];
    const w = lm[454].x - lm[234].x;
    if (Math.abs(w) > 1e-3) yaw = ((lm[1].x - lm[234].x) / w - 0.5) * 90;
  }
  return { yaw, eye: eyeRight - eyeLeft, mouth: b('mouthRight') - b('mouthLeft') };
}

// Ongeschaalde waarde voor het gekozen gebaar (positief = rechts, volgens de afstelling)
export function rawValue(mode, m, calib) {
  if (!m) return null;
  if (mode === 'mouth') return calib.ms * m.mouth;
  return calib.hs * m.yaw + calib.es * m.eye * EYE_DEG;
}

// Genormaliseerde waarde: 0 = neutraal, +1 = net zo ver naar rechts als bij het afstellen
export function normValue(mode, m, calib) {
  const v = rawValue(mode, m, calib);
  return v == null ? null : (v - calib.base) / calib.range;
}

/**
 * Herkent gebaren uit een reeks genormaliseerde waarden. Los van de camera, zodat het te testen is.
 * feed(n, timeMs) geeft 'next', 'prev' of null terug.
 */
export function createDetector({ mode = 'turn', sensitivity = 'normaal', flip = false } = {}) {
  const thr = LEVELS[sensitivity] ?? LEVELS.normaal;
  const hold = HOLD_MS[mode] ?? 200;
  let armed = true, lastFire = -1e9, calmSince = null, overSince = null, overDir = 0;
  let smooth = null;
  return {
    threshold: thr,
    feed(n, t) {
      if (n == null) { overSince = null; return null; }
      // licht gladstrijken tegen ruis
      smooth = smooth == null ? n : smooth * 0.45 + n * 0.55;
      const s = smooth, a = Math.abs(s);
      if (a < 0.25) {
        if (calmSince == null) calmSince = t;
        if (!armed && t - calmSince >= REARM_MS) armed = true;
      } else calmSince = null;
      const dir = a > thr ? Math.sign(s) : 0;
      if (dir !== overDir) { overDir = dir; overSince = dir ? t : null; }
      if (armed && dir && t - overSince >= hold && t - lastFire > COOLDOWN_MS) {
        armed = false; lastFire = t;
        let g = dir > 0 ? 'next' : 'prev';
        if (flip) g = g === 'next' ? 'prev' : 'next';
        return g;
      }
      return null;
    },
    get value() { return smooth; },
  };
}

// Camera + herkenning starten. onFrame(metingen) wordt ~15x per seconde aangeroepen.
async function startCamera({ onFrame, onStatus }) {
  let stopped = false, stream = null, timer = null;
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.setAttribute('playsinline', '');
  video.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:0;top:0';
  document.body.append(video);
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    stream?.getTracks().forEach((t) => t.stop());
    video.remove();
  };
  try {
    onStatus?.('laden');
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } }, audio: false });
    if (stopped) { stop(); return { stop }; }
    video.srcObject = stream;
    await video.play();
    const landmarker = await getLandmarker();
    if (stopped) return { stop };
    let lastFace = null;
    const tick = () => {
      if (stopped) return;
      if (document.visibilityState === 'visible' && video.readyState >= 2) {
        const now = performance.now();
        let res = null;
        try { res = landmarker.detectForVideo(video, now); } catch { /* beeld overslaan */ }
        const m = measureRaw(res);
        const face = m != null;
        if (face !== lastFace) { lastFace = face; onStatus?.(face ? 'ok' : 'geen-gezicht'); }
        onFrame?.(m, now);
      }
      timer = setTimeout(tick, 66); // ~15 keer per seconde: zuinig met de batterij
    };
    tick();
  } catch (e) {
    stop();
    const msg = e?.name === 'NotAllowedError' ? 'Geen toegang tot de camera. Sta de camera toe in de instellingen van je telefoon.'
      : e?.name === 'NotFoundError' ? 'Geen voorcamera gevonden.'
        : 'Gezichtsherkenning kon niet starten (eerste keer is internet nodig).';
    onStatus?.('fout', msg);
  }
  return { stop };
}

/**
 * Start herkenning van gebaren.
 * onGesture('next'|'prev'), onStatus(state, bericht), onSignal(genormaliseerde waarde), onRaw(metingen)
 */
export async function startGestures({ mode, sensitivity, flip, calib, onGesture, onStatus, onSignal, onRaw }) {
  const c = calib?.[mode] || DEFAULT_CALIB[mode];
  const det = createDetector({ mode, sensitivity, flip });
  return startCamera({
    onStatus,
    onFrame: (m, now) => {
      onRaw?.(m, now);
      const n = normValue(mode, m, c);
      const g = det.feed(n, now);
      onSignal?.(det.value == null || n == null ? null : det.value, det.threshold);
      if (g) onGesture?.(g);
    },
  });
}

/**
 * Berekent een afstelling uit opgenomen metingen.
 * samples: { neutral: [m...], right: [m...], left: [m...] }
 */
export function computeCalibration(mode, samples) {
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
  // de meest uitgesproken helft van een fase (het moment dat je het gebaar echt maakt)
  const peak = (vals, sign) => {
    const s = [...vals].sort((x, y) => sign * (y - x));
    return med(s.slice(0, Math.max(1, Math.ceil(s.length / 2))));
  };
  const get = (arr, k) => arr.filter(Boolean).map((m) => m[k]);
  if (mode === 'mouth') {
    const n = med(get(samples.neutral, 'mouth'));
    const rAll = get(samples.right, 'mouth'), lAll = get(samples.left, 'mouth');
    const ms = med(rAll) >= med(lAll) ? 1 : -1;
    const r = peak(rAll.map((v) => ms * (v - n)), 1);
    const l = peak(lAll.map((v) => ms * (v - n)), -1);
    const range = Math.min(Math.abs(r), Math.abs(l));
    if (!(range > 0.04) || r <= 0 || l >= 0) return { ok: false, reason: 'Het verschil tussen rechts en links was te klein. Probeer het gebaar iets duidelijker.' };
    return { ok: true, calib: { ms, base: ms * n, range } };
  }
  const nYaw = med(get(samples.neutral, 'yaw')), nEye = med(get(samples.neutral, 'eye'));
  const hs = med(get(samples.right, 'yaw')) >= med(get(samples.left, 'yaw')) ? 1 : -1;
  const es = med(get(samples.right, 'eye')) >= med(get(samples.left, 'eye')) ? 1 : -1;
  const val = (m) => hs * (m.yaw - nYaw) + es * (m.eye - nEye) * EYE_DEG;
  const r = peak(samples.right.filter(Boolean).map(val), 1);
  const l = peak(samples.left.filter(Boolean).map(val), -1);
  const range = Math.min(Math.abs(r), Math.abs(l));
  if (!(range > 8) || r <= 0 || l >= 0) return { ok: false, reason: 'Je keek niet ver genoeg opzij. Kijk echt even naar rechts en naar links, met hoofd én ogen.' };
  return { ok: true, calib: { hs, es, base: hs * nYaw + es * nEye * EYE_DEG, range } };
}

/**
 * Neemt een afstelling op: roept onStep(fase, secondenOver) aan en verzamelt metingen.
 * Fases: 'neutral' (naar het scherm kijken), 'right', 'left'. Geeft { ok, calib | reason } terug.
 */
export async function recordCalibration(mode, { onStep, onStatus, seconds = 2 } = {}) {
  const samples = { neutral: [], right: [], left: [] };
  let phase = null;
  const cam = await startCamera({ onStatus, onFrame: (m) => { if (phase) samples[phase].push(m); } });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    for (const p of ['neutral', 'right', 'left']) {
      phase = null;
      onStep?.(p, 'klaar');
      await wait(1200); // even tijd om het gebaar te maken
      phase = p;
      for (let s = seconds; s > 0; s--) { onStep?.(p, s); await wait(1000); }
      phase = null;
    }
  } finally {
    cam.stop();
  }
  if (samples.neutral.filter(Boolean).length < 5) return { ok: false, reason: 'Je gezicht was niet goed in beeld. Houd je telefoon recht voor je.' };
  return computeCalibration(mode, samples);
}
