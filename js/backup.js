// Back-up: alles in één bestand (één regel per stuk/bladzijde), en terugzetten.
import { db } from './db.js';

const MAGIC = 'bladmuziek-backup';

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
function base64ToBlob(b64, type) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type });
}

const BLOB_FIELDS = ['blob', 'thumb', 'original'];

export async function makeBackup(onProgress) {
  const pieces = await db.getPieces();
  const pageIds = pieces.flatMap((p) => p.pageIds);
  const parts = [JSON.stringify({ type: MAGIC, version: 1, date: new Date().toISOString(), pieces: pieces.length, pages: pageIds.length }) + '\n'];
  for (const p of pieces) {
    const out = { ...p };
    if (p.cover instanceof Blob) out.cover = { b64: await blobToBase64(p.cover), type: p.cover.type };
    parts.push(JSON.stringify({ kind: 'piece', data: out }) + '\n');
  }
  let done = 0;
  for (const id of pageIds) {
    const pg = await db.getPage(id);
    if (!pg) continue;
    const out = { ...pg };
    for (const f of BLOB_FIELDS) {
      if (pg[f] instanceof Blob) out[f] = { b64: await blobToBase64(pg[f]), type: pg[f].type };
    }
    parts.push(JSON.stringify({ kind: 'page', data: out }) + '\n');
    onProgress?.(++done, pageIds.length);
  }
  return new Blob(parts, { type: 'application/octet-stream' });
}

export function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

// Leest het bestand regel voor regel (ook grote back-ups)
async function* lines(file) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim()) yield line;
    }
  }
  if (buf.trim()) yield buf;
}

// Zet een back-up terug. Bestaande stukken met hetzelfde id worden overschreven, andere blijven staan.
export async function restoreBackup(file, onProgress) {
  let header = null, pieces = 0, pages = 0;
  for await (const line of lines(file)) {
    const obj = JSON.parse(line);
    if (!header) {
      if (obj.type !== MAGIC && obj.type !== 'pianoblad-backup') throw new Error('Dit is geen Bladmuziek-back-up');
      header = obj;
      continue;
    }
    if (obj.kind === 'piece') {
      const p = obj.data;
      if (p.cover && p.cover.b64 != null) p.cover = base64ToBlob(p.cover.b64, p.cover.type);
      else delete p.cover;
      await db.putPiece(p); pieces++;
    }
    else if (obj.kind === 'page') {
      const pg = obj.data;
      for (const f of BLOB_FIELDS) if (pg[f] && pg[f].b64 != null) pg[f] = base64ToBlob(pg[f].b64, pg[f].type);
      await db.putPage(pg);
      pages++;
      onProgress?.(pages, header.pages);
    }
  }
  if (!header) throw new Error('Leeg bestand');
  return { pieces, pages };
}
