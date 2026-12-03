import type { DemoVault, Txn } from '@shared/types.ts';

/**
 * The user's own vault, kept in this browser's IndexedDB so it survives a reload and never
 * goes anywhere. Every call is wrapped: private windows and blocked storage must not break
 * the app, they only mean the data is not remembered.
 *
 * The transactions are stored in blocks of 20,000 rather than as one object, so a statement of
 * a million rows is written and read a block at a time, with progress, instead of being cloned
 * in one go. The vault's other fields are written last, so a save that is interrupted leaves
 * the previous vault intact.
 */
const DB = 'datashadow';
const STORE = 'vault';
const KEY = 'current';
const BLOCK = 20_000;
const blockKey = (i: number) => `tx:${i}`;

type Meta = Omit<DemoVault, 'transactions'> & { blocks?: number; count?: number; transactions?: Txn[] };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function request<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const valid = (v: Meta | undefined): v is Meta =>
  !!v && (v.source === 'imported' || v.source === 'sample') && !!v.person;

export async function loadSavedVault(onProgress?: (done: number, of: number) => void): Promise<DemoVault | null> {
  let db: IDBDatabase | null = null;
  try {
    db = await open();
    const meta = (await request(db, 'readonly', (s) => s.get(KEY))) as Meta | undefined;
    if (!valid(meta)) return null;
    if (Array.isArray(meta.transactions)) return meta as DemoVault;        // saved by an earlier version, in one piece
    const blocks = meta.blocks ?? 0;
    const transactions: Txn[] = [];
    for (let i = 0; i < blocks; i++) {
      const part = (await request(db, 'readonly', (s) => s.get(blockKey(i)))) as Txn[] | undefined;
      if (!part) return null;                                               // a block is missing: treat the vault as lost
      for (const t of part) transactions.push(t);
      onProgress?.(i + 1, blocks);
    }
    const { blocks: _b, count: _c, transactions: _t, ...rest } = meta;
    return { ...rest, transactions };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Returns false when the browser would not store it, so the UI can say the data is not remembered. */
export async function saveVault(vault: DemoVault, onProgress?: (fraction: number) => void): Promise<boolean> {
  let db: IDBDatabase | null = null;
  try {
    db = await open();
    const blocks = Math.max(1, Math.ceil(vault.transactions.length / BLOCK));
    for (let i = 0; i < blocks; i++) {
      const part = vault.transactions.slice(i * BLOCK, (i + 1) * BLOCK);
      await request(db, 'readwrite', (s) => s.put(part, blockKey(i)));
      onProgress?.((i + 1) / (blocks + 1));
      await new Promise((r) => setTimeout(r, 0));                          // let the page paint between blocks
    }
    const { transactions, ...rest } = vault;
    const meta: Meta = { ...rest, blocks, count: transactions.length };
    await request(db, 'readwrite', (s) => s.put(meta, KEY));
    // Blocks left over from a longer vault saved before.
    const keys = (await request(db, 'readonly', (s) => s.getAllKeys())) as IDBValidKey[];
    for (const k of keys) {
      const m = typeof k === 'string' ? /^tx:(\d+)$/.exec(k) : null;
      if (m && Number(m[1]) >= blocks) await request(db, 'readwrite', (s) => s.delete(k));
    }
    onProgress?.(1);
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export async function clearSavedVault(): Promise<void> {
  let db: IDBDatabase | null = null;
  try {
    db = await open();
    await request(db, 'readwrite', (s) => s.clear());
  } catch {
    /* nothing was stored, or storage is blocked */
  } finally {
    db?.close();
  }
}
