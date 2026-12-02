import type { DemoVault } from '@shared/types.ts';

/**
 * The user's own vault, kept in this browser's IndexedDB so it survives a reload and never
 * goes anywhere. Every call is wrapped: private windows and blocked storage must not break
 * the app, they only mean the data is not remembered.
 */
const DB = 'datashadow';
const STORE = 'vault';
const KEY = 'current';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadSavedVault(): Promise<DemoVault | null> {
  try {
    const v = (await run('readonly', (s) => s.get(KEY))) as DemoVault | undefined;
    return v && (v.source === 'imported' || v.source === 'sample') && Array.isArray(v.transactions) && v.person ? v : null;
  } catch {
    return null;
  }
}

/** Returns false when the browser would not store it, so the UI can say the data is not remembered. */
export async function saveVault(vault: DemoVault): Promise<boolean> {
  try {
    await run('readwrite', (s) => s.put(vault, KEY));
    return true;
  } catch {
    return false;
  }
}

export async function clearSavedVault(): Promise<void> {
  try {
    await run('readwrite', (s) => s.delete(KEY));
  } catch {
    /* nothing was stored, or storage is blocked */
  }
}
