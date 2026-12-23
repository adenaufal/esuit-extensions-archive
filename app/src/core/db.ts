import { dedupe, mergeItems } from '../platforms/util';
import type { Session } from './messages';
import type { Item } from './types';

const DB_NAME = 'exports';
const DB_VERSION = 1;
const PAGE_SIZE = 500;

export interface StoredItem {
  sessionId: string;
  id: string;
  /** Capture order within the session. */
  seq: number;
  item: Item;
}

/** Pure half of appendItems: what to write, given the records that already exist. */
export function mergeBatch(
  sessionId: string, count: number, existing: Map<string, StoredItem>, items: Item[],
): { puts: StoredItem[]; count: number } {
  let next = count;
  const puts = dedupe(items).map((item): StoredItem => {
    const old = existing.get(item.id);
    return old ? { ...old, item: mergeItems(old.item, item) } : { sessionId, id: item.id, seq: next++, item };
  });
  return { puts, count: next };
}

const result = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

let connection: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (connection) return connection;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('sessions', { keyPath: 'id' });
      req.result.createObjectStore('items', { keyPath: ['sessionId', 'id'] })
        .createIndex('order', ['sessionId', 'seq']);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); connection = null; };
      db.onclose = () => { connection = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  connection = opening;
  opening.catch(() => { connection = null; });
  return opening;
}

/** `work` may only await requests of this transaction, or IndexedDB commits it early. */
async function transact<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
  const tx = (await open()).transaction(['sessions', 'items'], mode);
  const committed = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('The save was cancelled.'));
  });
  const working = work(tx).catch((e: unknown) => {
    try { tx.abort(); } catch { /* already finished */ }
    throw e;
  });
  const [value] = await Promise.all([working, committed]);
  return value;
}

const itemsOf = (sessionId: string) => IDBKeyRange.bound([sessionId], [sessionId, []]);

export function createSession(session: Session): Promise<void> {
  return transact('readwrite', async (tx) => {
    await result(tx.objectStore('sessions').add({ ...session, count: 0 }));
  });
}

/** Returns the number of unique items in the session after the write. */
export function appendItems(sessionId: string, items: Item[]): Promise<number> {
  return transact('readwrite', async (tx) => {
    const sessions = tx.objectStore('sessions');
    const store = tx.objectStore('items');
    const session = await result<Session | undefined>(sessions.get(sessionId));
    if (!session) throw new Error('This export was deleted while it was still running.');

    const ids = [...new Set(items.map((i) => i.id))];
    const found = await Promise.all(ids.map((id) => result<StoredItem | undefined>(store.get([sessionId, id]))));
    const existing = new Map(found.flatMap((r) => (r ? [[r.id, r] as const] : [])));

    const { puts, count } = mergeBatch(sessionId, session.count, existing, items);
    await Promise.all([
      ...puts.map((p) => result(store.put(p))),
      result(sessions.put({ ...session, count, updatedAt: new Date().toISOString() })),
    ]);
    return count;
  });
}

/** Newest first. */
export async function listSessions(): Promise<Session[]> {
  const all = await transact('readonly', (tx) => result<Session[]>(tx.objectStore('sessions').getAll()));
  return all.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function getSession(sessionId: string): Promise<Session | null> {
  return (await transact('readonly', (tx) => result<Session | undefined>(tx.objectStore('sessions').get(sessionId)))) ?? null;
}

/** Yields items in capture order, reading a page at a time. */
export async function* iterateItems(sessionId: string): AsyncGenerator<Item, void, undefined> {
  let after = -1;
  for (;;) {
    const range = IDBKeyRange.bound([sessionId, after], [sessionId, Infinity], true);
    const page = await transact('readonly', (tx) =>
      result<StoredItem[]>(tx.objectStore('items').index('order').getAll(range, PAGE_SIZE)));
    for (const record of page) yield record.item;
    const last = page.at(-1);
    if (!last || page.length < PAGE_SIZE) return;
    after = last.seq;
  }
}

export async function getItems(sessionId: string): Promise<Item[]> {
  const items: Item[] = [];
  for await (const item of iterateItems(sessionId)) items.push(item);
  return items;
}

export function deleteSession(sessionId: string): Promise<void> {
  return transact('readwrite', async (tx) => {
    await Promise.all([
      result(tx.objectStore('sessions').delete(sessionId)),
      result(tx.objectStore('items').delete(itemsOf(sessionId))),
    ]);
  });
}

export function deleteEverything(): Promise<void> {
  return transact('readwrite', async (tx) => {
    await Promise.all([result(tx.objectStore('sessions').clear()), result(tx.objectStore('items').clear())]);
  });
}
