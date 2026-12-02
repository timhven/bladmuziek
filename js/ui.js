// Kleine hulpfuncties voor de schermen

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

// Object-URL's voor afbeeldingen bijhouden zodat we ze netjes opruimen
const urls = new Set();
export function blobUrl(blob) {
  const u = URL.createObjectURL(blob);
  urls.add(u);
  return u;
}
export function revokeAll() {
  for (const u of urls) URL.revokeObjectURL(u);
  urls.clear();
}

let busyEl;
export function showBusy(text) {
  if (!busyEl) {
    busyEl = h('div', { class: 'busy' }, h('div', { class: 'busy-box' }, h('div', { class: 'spinner' }), h('div', { class: 'busy-text' })));
    document.body.append(busyEl);
  }
  busyEl.querySelector('.busy-text').textContent = text || 'Bezig…';
  busyEl.hidden = false;
}
export function hideBusy() { if (busyEl) busyEl.hidden = true; }

export function toast(text, ms = 2200) {
  const t = h('div', { class: 'toast' }, text);
  document.body.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, ms);
}

// Algemene dialoog met knoppen. buttons: [{label, value, primary, danger}]
export function dialog({ title, body, buttons }) {
  return new Promise((resolve) => {
    const d = h('dialog', { class: 'dlg' });
    const close = (v) => { d.close(); d.remove(); resolve(v); };
    d.append(
      title ? h('h2', null, title) : null,
      body ? (body instanceof Node ? body : h('p', null, body)) : null,
      h('div', { class: 'dlg-buttons' }, buttons.map((b) =>
        h('button', { class: 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''), type: 'button', onclick: () => close(typeof b.value === 'function' ? b.value() : b.value) }, b.label)))
    );
    d.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
    document.body.append(d);
    d.showModal();
  });
}

export function confirmDialog(title, text, okLabel = 'OK', danger = false) {
  return dialog({ title, body: text, buttons: [{ label: 'Annuleren', value: false }, { label: okLabel, value: true, primary: !danger, danger }] });
}

export function askText(title, { value = '', placeholder = '', suggestions = [], okLabel = 'OK' } = {}) {
  const listId = 'dl' + Math.random().toString(36).slice(2);
  const input = h('input', { class: 'input', type: 'text', value, placeholder, list: suggestions.length ? listId : null, autocomplete: 'off' });
  const body = h('div', null, input, suggestions.length ? h('datalist', { id: listId }, suggestions.map((s) => h('option', { value: s }))) : null);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); input.closest('dialog').querySelector('.btn.primary').click(); }
  });
  const p = dialog({ title, body, buttons: [{ label: 'Annuleren', value: null }, { label: okLabel, value: () => input.value.trim() || null, primary: true }] });
  setTimeout(() => input.focus(), 50);
  return p;
}

// Lijst met keuzes onderaan het scherm
export function actionSheet(title, actions) {
  return dialog({
    title,
    body: null,
    buttons: [...actions.map((a) => ({ label: a.label, value: a.value, danger: a.danger })), { label: 'Sluiten', value: null }],
  });
}

// Bestandskiezer openen (moet vanuit een tik van de gebruiker)
export function pickFiles({ accept, multiple = false, capture } = {}) {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept, style: 'display:none' });
    if (multiple) inp.multiple = true;
    if (capture) inp.setAttribute('capture', capture);
    inp.addEventListener('change', () => { resolve([...inp.files]); inp.remove(); });
    inp.addEventListener('cancel', () => { resolve([]); inp.remove(); });
    document.body.append(inp);
    inp.click();
  });
}

export const LABEL_SUGGESTIONS = ['Aan het oefenen', 'Kan ik spelen', 'Wil ik leren', 'Favoriet', 'Voor les'];
