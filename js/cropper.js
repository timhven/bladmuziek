// Scherm om de vier hoeken van de bladzijde te controleren of te verslepen.
import { h } from './ui.js';
import { detectCorners, fullCorners, rotateCanvas90, rotatePoint90, orderCorners } from './imaging.js';

/**
 * @param {HTMLCanvasElement} canvas  originele foto
 * @param {object} opts {corners, enhance, counter: "2 van 5", allowBatch}
 * @returns Promise<{canvas, corners, enhance, batch?}|null>
 */
export function openCropper(canvas, opts = {}) {
  return new Promise((resolve) => {
    let src = canvas;
    let corners = opts.corners ? opts.corners.map((p) => ({ ...p })) : detectCorners(src).corners;
    let enhance = opts.enhance !== false;

    const stage = h('div', { class: 'crop-stage' });
    const view = h('canvas', { class: 'crop-img' });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'crop-svg');
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    poly.setAttribute('class', 'crop-poly');
    svg.append(poly);
    const handles = [0, 1, 2, 3].map(() => h('div', { class: 'crop-handle' }));
    const loupe = h('canvas', { class: 'crop-loupe', width: 140, height: 140 });
    stage.append(view, svg, ...handles, loupe);

    const enhanceBtn = h('button', { class: 'btn small', type: 'button' });
    const syncEnhance = () => { enhanceBtn.textContent = enhance ? '✨ Verbeteren: aan' : '✨ Verbeteren: uit'; enhanceBtn.classList.toggle('on', enhance); };
    syncEnhance();

    const root = h('div', { class: 'cropper' },
      h('div', { class: 'crop-top' },
        h('span', { class: 'crop-title' }, (opts.title || 'Hoeken van de bladzijde') + (opts.counter ? ` · ${opts.counter}` : '')),
        h('span', { class: 'crop-hint' }, 'Sleep de bolletjes naar de hoeken van het papier')),
      stage,
      h('div', { class: 'crop-tools' },
        h('button', { class: 'btn small', type: 'button', onclick: () => { corners = detectCorners(src).corners; layout(); } }, '🔍 Automatisch'),
        h('button', { class: 'btn small', type: 'button', onclick: () => { corners = fullCorners(src.width, src.height); layout(); } }, '⬜ Hele foto'),
        h('button', { class: 'btn small', type: 'button', onclick: rotate }, '↻ Draaien'),
        opts.noEnhance ? null : enhanceBtn),
      h('div', { class: 'crop-actions' },
        h('button', { class: 'btn', type: 'button', onclick: () => finish(null) }, 'Annuleren'),
        opts.allowBatch ? h('button', { class: 'btn', type: 'button', onclick: () => finish({ batch: true }) }, 'Rest automatisch') : null,
        h('button', { class: 'btn primary', type: 'button', onclick: () => finish({}) }, 'Opslaan ✓'))
    );
    enhanceBtn.addEventListener('click', () => { enhance = !enhance; syncEnhance(); });
    document.body.append(root);

    let scale = 1, offX = 0, offY = 0;
    function layout() {
      const r = stage.getBoundingClientRect();
      const pad = 18;
      scale = Math.min((r.width - pad * 2) / src.width, (r.height - pad * 2) / src.height);
      const dw = src.width * scale, dh = src.height * scale;
      offX = (r.width - dw) / 2; offY = (r.height - dh) / 2;
      const dpr = window.devicePixelRatio || 1;
      view.width = Math.round(dw * dpr); view.height = Math.round(dh * dpr);
      view.style.cssText = `left:${offX}px;top:${offY}px;width:${dw}px;height:${dh}px`;
      const ctx = view.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, 0, 0, view.width, view.height);
      svg.setAttribute('width', r.width); svg.setAttribute('height', r.height);
      draw();
    }
    const toScreen = (p) => ({ x: offX + p.x * scale, y: offY + p.y * scale });
    function draw() {
      const pts = corners.map(toScreen);
      poly.setAttribute('points', pts.map((p) => `${p.x},${p.y}`).join(' '));
      pts.forEach((p, i) => { handles[i].style.transform = `translate(${p.x}px, ${p.y}px)`; });
    }

    function rotate() {
      const oldH = src.height;
      src = rotateCanvas90(src);
      corners = orderCorners(corners.map((p) => rotatePoint90(p, oldH)));
      layout();
    }

    function showLoupe(p, sp) {
      const ctx = loupe.getContext('2d');
      const z = 2.5 / scale; // bronpixels per loupe-pixel omgekeerd
      const size = 140 / (scale * 2.5);
      ctx.clearRect(0, 0, 140, 140);
      ctx.drawImage(src, p.x - size / 2, p.y - size / 2, size, size, 0, 0, 140, 140);
      ctx.strokeStyle = '#e0457b'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(70, 52); ctx.lineTo(70, 88); ctx.moveTo(52, 70); ctx.lineTo(88, 70); ctx.stroke();
      void z;
      const r = stage.getBoundingClientRect();
      const lx = sp.x < r.width / 2 ? r.width - 156 : 16;
      loupe.style.transform = `translate(${lx}px, 16px)`;
      loupe.style.display = 'block';
    }

    handles.forEach((el, i) => {
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        el.classList.add('drag');
        const move = (ev) => {
          const r = stage.getBoundingClientRect();
          const sx = ev.clientX - r.left, sy = ev.clientY - r.top;
          const p = {
            x: Math.min(src.width, Math.max(0, (sx - offX) / scale)),
            y: Math.min(src.height, Math.max(0, (sy - offY) / scale)),
          };
          corners[i] = p;
          draw();
          showLoupe(p, { x: sx, y: sy });
        };
        const up = () => {
          el.classList.remove('drag');
          loupe.style.display = 'none';
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      });
    });

    const ro = new ResizeObserver(layout);
    ro.observe(stage);

    function finish(extra) {
      ro.disconnect();
      root.remove();
      if (!extra) return resolve(null);
      resolve({ canvas: src, corners: orderCorners(corners), enhance, batch: !!extra.batch });
    }
  });
}
