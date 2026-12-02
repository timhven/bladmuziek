// Opslag op de telefoon zelf (IndexedDB). Alles blijft lokaal op het toestel.
const DB_NAME = 'bladmuziek';
const DB_VERSION = 1;
let dbPromise;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('pieces')) d.createObjectStore('pieces', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('pages')) {
          const s = d.createObjectStore('pages', { keyPath: 'id' });
          s.createIndex('pieceId', 'pieceId');
        }
        if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbPromise;
}

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

// Voert fn uit binnen één transactie; resultaat komt terug als de transactie klaar is.
async function tx(stores, mode, fn) {
  const d = await openDb();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let out;
    Promise.resolve(fn(t)).then((v) => { out = v; }, reject);
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transactie afgebroken'));
  });
}

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export const db = {
  getPieces: () => tx(['pieces'], 'readonly', (t) => req(t.objectStore('pieces').getAll())),
  getPiece: (id) => tx(['pieces'], 'readonly', (t) => req(t.objectStore('pieces').get(id))),
  putPiece: (p) => {
    p.updatedAt = Date.now();
    return tx(['pieces'], 'readwrite', (t) => req(t.objectStore('pieces').put(p)));
  },
  deletePiece: (id) => tx(['pieces', 'pages'], 'readwrite', async (t) => {
    t.objectStore('pieces').delete(id);
    const keys = await req(t.objectStore('pages').index('pieceId').getAllKeys(id));
    for (const k of keys) t.objectStore('pages').delete(k);
  }),
  getPage: (id) => tx(['pages'], 'readonly', (t) => req(t.objectStore('pages').get(id))),
  putPage: (pg) => tx(['pages'], 'readwrite', (t) => req(t.objectStore('pages').put(pg))),
  deletePage: (id) => tx(['pages'], 'readwrite', (t) => req(t.objectStore('pages').delete(id))),
  // Pagina's in de volgorde van piece.pageIds
  getPagesFor: async (piece) => {
    const all = await tx(['pages'], 'readonly', (t) => req(t.objectStore('pages').index('pieceId').getAll(piece.id)));
    const map = new Map(all.map((p) => [p.id, p]));
    return piece.pageIds.map((id) => map.get(id)).filter(Boolean);
  },
  getAllPages: () => tx(['pages'], 'readonly', (t) => req(t.objectStore('pages').getAll())),
  getSetting: (k) => tx(['settings'], 'readonly', (t) => req(t.objectStore('settings').get(k))),
  setSetting: (k, v) => tx(['settings'], 'readwrite', (t) => req(t.objectStore('settings').put(v, k))),
};
