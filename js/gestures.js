// Omslaan zonder handen: gebaren herkennen via de voorcamera.
// Alles gebeurt op de telefoon zelf; er gaan geen camerabeelden het toestel af.
//
// Twee soorten gebaren:
//  - 'turn':  hoofd kort opzij draaien (rechts = verder, links = terug)
//  - 'mouth': mond kort opzij trekken (zoals bij forScore)
// Na een gebaar moet je eerst weer "recht" kijken voordat het volgende gebaar telt.

const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// drempels per gevoeligheid (hoe ver je moet draaien / trekken)
const THRESHOLDS = {
  turn: { laag: 0.17, normaal: 0.12, hoog: 0.08 },
  mouth: { laag: 0.6, normaal: 0.42, hoog: 0.28 },
};
const COOLDOWN_MS = 900;   // minimale tijd tussen twee omslagen
const REARM_MS = 350;      // eerst zo lang weer "recht" voordat het volgende gebaar telt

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
      });
      try { return await make('GPU'); } catch { return await make('CPU'); }
    })().catch((e) => { landmarkerPromise = null; throw e; });
  }
  return landmarkerPromise;
}

// Ruwe meetwaarde uit één camerabeeld
export function measure(mode, result) {
  const lm = result?.faceLandmarks?.[0];
  if (!lm) return null;
  if (mode === 'mouth') {
    const cats = result.faceBlendshapes?.[0]?.categories || [];
    const get = (n) => cats.find((c) => c.categoryName === n)?.score || 0;
    return get('mouthRight') - get('mouthLeft');
  }
  // neuspunt (1) ten opzichte van de linker- (234) en rechterkant (454) van het gezicht
  const l = lm[234], r = lm[454], nose = lm[1];
  const w = r.x - l.x;
  if (Math.abs(w) < 1e-3) return null;
  return (nose.x - l.x) / w;
}

/**
 * Herkent gebaren uit een reeks meetwaarden. Los van de camera, zodat het te testen is.
 * feed(value, timeMs) geeft 'next', 'prev' of null terug.
 */
export function createDetector({ mode = 'turn', sensitivity = 'normaal', flip = false } = {}) {
  const thr = THRESHOLDS[mode]?.[sensitivity] ?? THRESHOLDS.turn.normaal;
  let base = mode === 'mouth' ? 0 : null;
  const warm = [];
  let armed = true, lastFire = -1e9, calmSince = null;
  return {
    threshold: thr,
    get baseline() { return base; },
    feed(v, t) {
      if (v == null) return null;
      if (base == null) {
        // eerste beelden: middenstand bepalen
        warm.push(v);
        if (warm.length < 10) return null;
        base = warm.slice().sort((a, b) => a - b)[warm.length >> 1];
      }
      const s = v - base;
      const a = Math.abs(s);
      if (a < thr * 0.4) {
        if (calmSince == null) calmSince = t;
        // middenstand langzaam laten meebewegen (je zit niet altijd precies hetzelfde)
        if (mode !== 'mouth') base = base * 0.97 + v * 0.03;
        if (!armed && t - calmSince >= REARM_MS) armed = true;
      } else calmSince = null;
      if (armed && a > thr && t - lastFire > COOLDOWN_MS) {
        armed = false; lastFire = t;
        // hoofd naar rechts draaien = neus naar links in het (niet gespiegelde) camerabeeld
        let dir = mode === 'mouth' ? (s > 0 ? 'next' : 'prev') : (s < 0 ? 'next' : 'prev');
        if (flip) dir = dir === 'next' ? 'prev' : 'next';
        return dir;
      }
      return null;
    },
    signal(v) { return v == null || base == null ? null : (v - base) / thr; },
  };
}

/**
 * Start de camera en de herkenning.
 * onGesture('next'|'prev'), onStatus('laden'|'geen-gezicht'|'ok'|'fout', bericht), onSignal(waarde -1..1+)
 * Geeft { stop() } terug.
 */
export async function startGestures({ mode, sensitivity, flip, onGesture, onStatus, onSignal }) {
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
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 15 } }, audio: false });
    if (stopped) { stop(); return { stop }; }
    video.srcObject = stream;
    await video.play();
    const landmarker = await getLandmarker();
    if (stopped) return { stop };
    const det = createDetector({ mode, sensitivity, flip });
    let lastFace = true;
    const tick = () => {
      if (stopped) return;
      if (document.visibilityState === 'visible' && video.readyState >= 2) {
        const now = performance.now();
        let res = null;
        try { res = landmarker.detectForVideo(video, now); } catch { /* beeld overslaan */ }
        const v = measure(mode, res);
        const face = v != null;
        if (face !== lastFace) { lastFace = face; onStatus?.(face ? 'ok' : 'geen-gezicht'); }
        onSignal?.(det.signal(v));
        const g = det.feed(v, now);
        if (g) onGesture?.(g);
      }
      timer = setTimeout(tick, 66); // ~15 keer per seconde: zuinig met de batterij
    };
    onStatus?.('ok');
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
