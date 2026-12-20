/**
 * IndexedDB, hand-rolled and deliberately small.
 *
 * This is the source of truth for everything the user owns. Stage 2 adds the
 * notes and highlights stores; Stage 1 needs only the translation cache and the
 * durability plumbing, because getting persistence wrong is the one failure the
 * product exists to prevent.
 */

const DB_NAME = 'scriptura';
// Bumped when a store is added. The upgrade handler creates only what is
// missing, so it serves both a fresh install and an existing one.
const DB_VERSION = 3;

/** Downloaded translations, keyed by id. */
export const TRANSLATIONS = 'translations';
/** Small key/value settings — last-read location, export timestamps. */
export const SETTINGS = 'settings';
/** Markdown notes the user has written. The thing that must never be lost. */
export const NOTES = 'notes';
/** Verse highlights, anchored to {book_slug, chapter, verse}. */
export const HIGHLIGHTS = 'highlights';
/** Canvas boards — the spatial map of verses and notes, and its layout. */
export const BOARDS = 'boards';

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      // Separate stores on purpose: a corrupt or oversized translation must not
      // take the user's settings — later, their notes — down with it.
      if (!db.objectStoreNames.contains(TRANSLATIONS)) db.createObjectStore(TRANSLATIONS);
      if (!db.objectStoreNames.contains(SETTINGS)) db.createObjectStore(SETTINGS);
      if (!db.objectStoreNames.contains(NOTES)) db.createObjectStore(NOTES);
      if (!db.objectStoreNames.contains(HIGHLIGHTS)) db.createObjectStore(HIGHLIGHTS);
      if (!db.objectStoreNames.contains(BOARDS)) db.createObjectStore(BOARDS);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another tab'));
  });
  return dbPromise;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const request = fn(tx.objectStore(store));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        tx.onabort = () => reject(tx.error);
        // One request, so nothing more is coming. Left to commit by itself a
        // transaction waits for the page to hear this request succeed, and a
        // page being reloaded never does: a board flushed from `pagehide` came
        // back in its old place (tests/reader/board-save.spec.ts).
        if (mode === 'readwrite') tx.commit?.();
      })
  );
}

export const get = <T>(store: string, key: string): Promise<T | undefined> =>
  run<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);

export const put = (store: string, key: string, value: unknown): Promise<IDBValidKey> =>
  run<IDBValidKey>(store, 'readwrite', (s) => s.put(value, key));

export const del = (store: string, key: string): Promise<undefined> =>
  run<undefined>(store, 'readwrite', (s) => s.delete(key) as IDBRequest<undefined>);

export const keys = (store: string): Promise<IDBValidKey[]> =>
  run<IDBValidKey[]>(store, 'readonly', (s) => s.getAllKeys());

export const all = <T>(store: string): Promise<T[]> =>
  run<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);

/** One record for `writeTogether`: where it goes and under which key. */
export interface Write {
  store: string;
  key: string;
  value: unknown;
}

/**
 * Write records into several stores in ONE transaction, all or nothing.
 *
 * `adds` use `add()`, which fails on a key that already exists, and that
 * failure aborts the whole transaction: an import previews against what the
 * device held, and a record that appeared since (another tab) must stop it,
 * never be overwritten. `puts` use `put()`, for a record that is meant to be
 * replaced (the colour names, already merged with the device's).
 *
 * Resolves only when the transaction has **completed**, which is the browser's
 * word that everything is stored; rejects with the error that aborted it
 * (`ConstraintError` for an existing key, `QuotaExceededError` for no room).
 */
export function writeTogether(
  adds: Write[],
  puts: Write[] = [],
  /**
   * A record to update from what it holds *inside this transaction*: `update`
   * gets the current value and returns the one to store (or undefined to leave
   * it). For a record another tab may have changed since the caller looked.
   */
  patch?: { store: string; key: string; update: (current: unknown) => unknown }
): Promise<void> {
  return open().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const stores = [...new Set([...adds, ...puts, ...(patch ? [patch] : [])].map((w) => w.store))];
        if (stores.length === 0) return resolve();
        const tx = db.transaction(stores, 'readwrite');
        let failure: unknown = null;
        const fail = (error: unknown) => {
          failure ??= error;
          try {
            tx.abort();
          } catch {
            // Already finished or aborting; the abort handler reports.
          }
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(failure ?? tx.error ?? new Error('IndexedDB transaction aborted'));
        tx.onerror = () => fail(tx.error);
        try {
          for (const w of adds) {
            const request = tx.objectStore(w.store).add(w.value, w.key);
            request.onerror = () => fail(request.error);
          }
          for (const w of puts) {
            const request = tx.objectStore(w.store).put(w.value, w.key);
            request.onerror = () => fail(request.error);
          }
          if (patch) {
            const store = tx.objectStore(patch.store);
            const read = store.get(patch.key);
            read.onerror = () => fail(read.error);
            read.onsuccess = () => {
              try {
                const next = patch.update(read.result);
                if (next === undefined) return;
                const write = store.put(next, patch.key);
                write.onerror = () => fail(write.error);
              } catch (error) {
                fail(error);
              }
            };
          }
        } catch (error) {
          // A value the browser cannot store throws here, before any request ran.
          fail(error);
        }
      })
  );
}

/**
 * Read a store without letting its failure spread.
 *
 * Stores are read independently on purpose: a translation that fails to parse
 * must not take the user's notes down with it. Returns the fallback and reports
 * rather than throwing, because a reader that renders nothing because one store
 * is damaged is worse than one that renders what it still has.
 */
export async function readSafely<T>(
  store: string,
  fallback: T,
  onFailure?: (store: string, error: unknown) => void
): Promise<T> {
  try {
    return await all<T extends (infer U)[] ? U : never>(store) as T;
  } catch (error) {
    onFailure?.(store, error);
    return fallback;
  }
}

/**
 * Write, reporting failure **once**.
 *
 * A quota failure repeats on every keystroke. Warning each time buries the app
 * in toasts and trains the user to dismiss the one message that matters, so the
 * first failure per store is reported and the rest are counted silently until
 * a write succeeds again.
 */
const failedStores = new Set<string>();

export async function writeSafely(
  store: string,
  key: string,
  value: unknown,
  onFirstFailure?: (store: string, error: unknown) => void
): Promise<boolean> {
  try {
    await put(store, key, value);
    failedStores.delete(store);
    return true;
  } catch (error) {
    if (!failedStores.has(store)) {
      failedStores.add(store);
      onFirstFailure?.(store, error);
    }
    return false;
  }
}

/** Test seam: forget which stores have already reported a failure. */
export function resetWriteFailures(): void {
  failedStores.clear();
}

/**
 * Ask the browser not to evict this origin's storage.
 *
 * This is the whole product promise and it is only a *request*: the browser may
 * refuse, and "clear site data" wipes everything regardless. Callers must show
 * the real answer rather than assume success — an app that silently believes it
 * is durable is exactly how users lose work.
 */
export async function requestPersistence(): Promise<'persisted' | 'denied' | 'unsupported'> {
  if (!navigator.storage?.persist) return 'unsupported';
  if (await navigator.storage.persisted()) return 'persisted';
  return (await navigator.storage.persist()) ? 'persisted' : 'denied';
}

/** Bytes used and available, when the browser will say. */
export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (!navigator.storage?.estimate) return null;
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  return { usage, quota };
}
