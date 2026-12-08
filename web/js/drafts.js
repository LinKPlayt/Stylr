// Autosaves the current edit on the phone (IndexedDB) so it survives iOS closing the app.
// Media (clips, song) is written once per item; the small settings record is rewritten often.

const DB_NAME = 'stylr';
const META = 'meta';
const MEDIA = 'media';
let dbPromise = null;

function openDb() {
  if (!('indexedDB' in window)) return Promise.reject(new Error('no indexedDB'));
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(META);
      request.result.createObjectStore(MEDIA);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function run(store, mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const loadMeta = () => run(META, 'readonly', (s) => s.get('current'));
export const saveMeta = (meta) => run(META, 'readwrite', (s) => s.put(meta, 'current'));
export const getMedia = (id) => run(MEDIA, 'readonly', (s) => s.get(id));
const putRaw = (id, blob) => run(MEDIA, 'readwrite', (s) => s.put(blob, id));

/**
 * Stores a clip or song. Safari sometimes refuses a File straight from the picker
 * ("Error preparing Blob/File data"), so on failure the bytes are copied into a plain Blob.
 */
export async function putMedia(id, blob) {
  try {
    await putRaw(id, blob);
  } catch (error) {
    if (!(blob instanceof Blob) || blob.size > 400 * 1024 * 1024) throw error;
    await putRaw(id, new Blob([await blob.arrayBuffer()], { type: blob.type || 'application/octet-stream' }));
  }
}
export const deleteMedia = (id) => run(MEDIA, 'readwrite', (s) => s.delete(id));

export async function clearDraft() {
  await run(META, 'readwrite', (s) => s.clear());
  await run(MEDIA, 'readwrite', (s) => s.clear());
}

/** Asks Safari not to evict our storage (granted automatically for Home Screen apps). */
export function requestPersistence() {
  navigator.storage?.persist?.().catch(() => {});
}

// ---- Saved quotes (small, so localStorage) ----
const SAVED_KEY = 'stylr.savedQuotes';

export function loadSavedQuotes() {
  try { return JSON.parse(localStorage.getItem(SAVED_KEY)) ?? []; } catch { return []; }
}

export function storeSavedQuotes(quotes) {
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(quotes.slice(0, 100))); } catch {}
}
