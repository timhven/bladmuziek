// Metronoom met Web Audio. Tikken worden vooruit ingepland (lookahead), zodat het tempo
// strak blijft, ook als de telefoon even druk is.

export function createMetronome() {
  let ctx = null, timer = null, running = false;
  let bpm = 72, beats = 4, volume = 0.8;
  let nextTime = 0, beat = 0;
  const listeners = new Set();

  function click(time, accent) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = accent ? 1760 : 1100;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, volume * (accent ? 0.5 : 0.32)), time + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);
    osc.connect(gain).connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.06);
    // beeld laten meeknipperen op het juiste moment
    const delay = Math.max(0, (time - ctx.currentTime) * 1000);
    const b = beat;
    setTimeout(() => listeners.forEach((fn) => fn(b, accent)), delay);
  }

  function schedule() {
    while (nextTime < ctx.currentTime + 0.12) {
      const accent = beats > 1 && beat % beats === 0;
      click(nextTime, accent);
      nextTime += 60 / bpm;
      beat = beats > 1 ? (beat + 1) % beats : 0;
    }
  }

  return {
    // moet vanuit een tik van de gebruiker gestart worden (anders geeft de telefoon geen geluid)
    start() {
      if (running) return;
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      ctx.resume?.();
      running = true; beat = 0;
      nextTime = ctx.currentTime + 0.06;
      schedule();
      timer = setInterval(schedule, 25);
    },
    stop() {
      running = false;
      clearInterval(timer); timer = null;
    },
    close() { this.stop(); ctx?.close?.().catch(() => {}); ctx = null; },
    get running() { return running; },
    get bpm() { return bpm; },
    set bpm(v) { bpm = Math.max(20, Math.min(260, Math.round(v))); },
    get beats() { return beats; },
    set beats(v) { beats = Math.max(1, Math.min(12, Math.round(v))); beat = 0; },
    get volume() { return volume; },
    set volume(v) { volume = Math.max(0.05, Math.min(1, v)); },
    onBeat(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

// Tempo bepalen door een paar keer te tikken
export function createTapTempo() {
  let taps = [];
  return (now = performance.now()) => {
    if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
    taps.push(now);
    if (taps.length > 6) taps.shift();
    if (taps.length < 2) return null;
    const gaps = [];
    for (let i = 1; i < taps.length; i++) gaps.push(taps[i] - taps[i - 1]);
    const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    return Math.round(60000 / avg);
  };
}

// Italiaanse tempo-aanduiding bij een tempo (ter oriëntatie)
export function tempoName(bpm) {
  if (bpm < 50) return 'Largo';
  if (bpm < 66) return 'Adagio';
  if (bpm < 76) return 'Andante';
  if (bpm < 108) return 'Moderato';
  if (bpm < 120) return 'Allegretto';
  if (bpm < 160) return 'Allegro';
  return 'Presto';
}
