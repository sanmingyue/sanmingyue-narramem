import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { StorageAdapter } from './storage-adapter.js';
const tempDirs = [];
afterEach(async () => {
    while (tempDirs.length) {
        const d = tempDirs.pop();
        await fs.rm(d, { recursive: true, force: true });
    }
});
describe('M01 StorageAdapter & KeyedMutex', () => {
    it('blocks path traversal outside root', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'narramem-store-'));
        tempDirs.push(dir);
        const store = new StorageAdapter(dir);
        expect(() => store.resolve('../escape.txt')).toThrow(/越界/);
        expect(() => store.resolve('a/../../escape.txt')).toThrow(/越界/);
    });
    it('serializes 30 concurrent read-modify-write ops under withLock without lost updates', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'narramem-mutex-'));
        tempDirs.push(dir);
        const store = new StorageAdapter(dir);
        await store.writeJson('counter.json', { count: 0 });
        await Promise.all(Array.from({ length: 30 }, () => store.withLock('save-1', async () => {
            const cur = await store.readJson('counter.json', { count: 0 });
            await new Promise((r) => setTimeout(r, 1));
            await store.writeJson('counter.json', { count: cur.count + 1 });
        })));
        const final = await store.readJson('counter.json', { count: 0 });
        expect(final.count).toBe(30);
    });
});
//# sourceMappingURL=storage-adapter.test.js.map