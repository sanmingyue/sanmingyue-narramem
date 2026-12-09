/**
 * 浏览器端 IndexedDB 插画缓存（`narramem-illus`）：
 * 服务端一个图片字节都不落盘，图片字节仅缓存在本地浏览器，按 `(saveId, turn, idx, seed)` 精准校验，
 * 超过 24 张自动按最久未访问（LRU）淘汰。
 */

const DB_NAME = 'narramem-illus';
const STORE_NAME = 'images';
const MAX_ITEMS = 24;

interface CachedImageRow {
  key: string;
  blob: Blob;
  seed: number;
  lastAccess: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function makeIllusCacheKey(saveId: string, turn: number, idx: number, seed: number): string {
  return `${saveId}::T${turn}::${idx}::${seed}`;
}

export async function getCachedIllusBlob(key: string): Promise<Blob | null> {
  try {
    const db = await openDb();
    return await new Promise<Blob | null>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(key);
      getReq.onsuccess = () => {
        const row = getReq.result as CachedImageRow | undefined;
        if (!row || !row.blob) {
          resolve(null);
          return;
        }
        row.lastAccess = Date.now();
        store.put(row);
        resolve(row.blob);
      };
      getReq.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function putCachedIllusBlob(key: string, blob: Blob, seed: number): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put({ key, blob, seed, lastAccess: Date.now() } satisfies CachedImageRow);

      const allReq = store.getAll();
      allReq.onsuccess = () => {
        const rows = (allReq.result as CachedImageRow[]).sort((a, b) => a.lastAccess - b.lastAccess);
        while (rows.length > MAX_ITEMS) {
          const oldest = rows.shift();
          if (oldest) store.delete(oldest.key);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore storage quota errors
  }
}
