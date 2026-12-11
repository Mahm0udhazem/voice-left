// Saved results, one per video.
//
// The expensive thing about this extension is that it has to do the work again every time the same
// video is opened. A video he has already cleaned should not be cleaned twice: the result is kept
// here, keyed by the video id, and looked up before anything starts.
//
// IndexedDB rather than chrome.storage: a few minutes of Opus audio is megabytes, and
// chrome.storage.local caps at about ten. Nothing here talks to the network.

const DB_NAME = 'voice-left-cache';
const STORE = 'audio';
const VERSION = 1;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(db, mode) { return db.transaction(STORE, mode).objectStore(STORE); }

function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Store one result. `blob` is the audio; `id` is the video id. */
async function put(id, blob, extra = {}) {
  if (!id) throw new Error('a cache entry needs an id');
  const db = await open();
  try {
    await wrap(tx(db, 'readwrite').put({ id, blob, at: Date.now(), bytes: blob.size, ...extra }));
    return { id, bytes: blob.size };
  } finally { db.close(); }
}

/** The stored result for a video, or null. */
async function get(id) {
  const db = await open();
  try {
    const row = await wrap(tx(db, 'readonly').get(id));
    return row ? row.blob : null;
  } finally { db.close(); }
}

/** What is known about a video without loading its audio. */
async function info(id) {
  const db = await open();
  try {
    const row = await wrap(tx(db, 'readonly').get(id));
    return row ? { id: row.id, at: row.at, bytes: row.bytes } : null;
  } finally { db.close(); }
}

async function remove(id) {
  const db = await open();
  try { await wrap(tx(db, 'readwrite').delete(id)); } finally { db.close(); }
}

/** Every entry, newest first, without the audio. */
async function list() {
  const db = await open();
  try {
    const rows = await wrap(tx(db, 'readonly').getAll());
    return (rows || []).map((r) => ({ id: r.id, at: r.at, bytes: r.bytes })).sort((a, b) => b.at - a.at);
  } finally { db.close(); }
}

/** Keep the newest `keep` results and drop the rest, so the store cannot grow without limit. */
async function trim(keep = 12) {
  const rows = await list();
  const drop = rows.slice(keep);
  for (const r of drop) await remove(r.id);
  return { kept: Math.min(rows.length, keep), dropped: drop.length };
}

// Classic scripts only in this extension, so the store hangs itself on the global instead of
// being imported.
self.VLCache = { put, get, info, remove, list, trim };
