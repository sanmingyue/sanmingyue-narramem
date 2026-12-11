import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { KeyedMutex } from '@narramem/shared';
import { assertInsideRoot } from './paths.js';
export function sha256(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}
export async function exists(filePath) {
    try {
        await fs.access(filePath);
        return true;
    }
    catch {
        return false;
    }
}
export async function ensureDir(dirPath) {
    await fs.mkdir(dirPath, { recursive: true });
}
/**
 * 原子写盘：同目录写随机临时文件后 rename 替换。
 * 针对 Windows 偶发杀毒/句柄短暂占用的 EPERM/EBUSY 做最多 3 次短退避重试。
 */
export async function writeAtomic(filePath, data) {
    const dir = path.dirname(filePath);
    await ensureDir(dir);
    const tmpName = `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const tmpPath = path.join(dir, tmpName);
    try {
        await fs.writeFile(tmpPath, data);
        let lastErr;
        for (let attempt = 0; attempt < 4; attempt++) {
            try {
                await fs.rename(tmpPath, filePath);
                return;
            }
            catch (err) {
                lastErr = err;
                if (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') {
                    await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
                    continue;
                }
                throw err;
            }
        }
        throw lastErr;
    }
    catch (err) {
        await fs.unlink(tmpPath).catch(() => { });
        throw err;
    }
}
export async function readTextSafe(filePath, fallback = '') {
    try {
        return await fs.readFile(filePath, 'utf8');
    }
    catch (err) {
        if (err?.code === 'ENOENT')
            return fallback;
        throw err;
    }
}
export async function readJsonSafe(filePath, fallback) {
    try {
        const raw = await fs.readFile(filePath, 'utf8');
        return JSON.parse(raw);
    }
    catch (err) {
        if (err?.code === 'ENOENT' || err instanceof SyntaxError)
            return fallback;
        throw err;
    }
}
export async function writeJsonAtomic(filePath, value) {
    const content = `${JSON.stringify(value, null, 2)}\n`;
    await writeAtomic(filePath, content);
}
/**
 * 隔离沙箱存储适配器：所有落盘操作强校验根边界并提供按存档键串行互斥锁。
 */
export class StorageAdapter {
    rootDir;
    mutex = new KeyedMutex();
    constructor(rootDir) {
        this.rootDir = rootDir;
    }
    resolve(...segments) {
        return assertInsideRoot(this.rootDir, path.join(this.rootDir, ...segments));
    }
    withLock(lockKey, fn) {
        return this.mutex.runExclusive(lockKey, fn);
    }
    async readText(relPath, fallback = '') {
        return readTextSafe(this.resolve(relPath), fallback);
    }
    async writeText(relPath, content) {
        await writeAtomic(this.resolve(relPath), content);
    }
    async readJson(relPath, fallback) {
        return readJsonSafe(this.resolve(relPath), fallback);
    }
    async writeJson(relPath, value) {
        await writeJsonAtomic(this.resolve(relPath), value);
    }
    async appendJsonl(relPath, record) {
        const full = this.resolve(relPath);
        await ensureDir(path.dirname(full));
        await fs.appendFile(full, `${JSON.stringify(record)}\n`, 'utf8');
    }
}
//# sourceMappingURL=storage-adapter.js.map