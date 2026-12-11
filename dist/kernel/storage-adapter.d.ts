export declare function sha256(data: Buffer | string): string;
export declare function exists(filePath: string): Promise<boolean>;
export declare function ensureDir(dirPath: string): Promise<void>;
/**
 * 原子写盘：同目录写随机临时文件后 rename 替换。
 * 针对 Windows 偶发杀毒/句柄短暂占用的 EPERM/EBUSY 做最多 3 次短退避重试。
 */
export declare function writeAtomic(filePath: string, data: Buffer | string): Promise<void>;
export declare function readTextSafe(filePath: string, fallback?: string): Promise<string>;
export declare function readJsonSafe<T>(filePath: string, fallback: T): Promise<T>;
export declare function writeJsonAtomic(filePath: string, value: unknown): Promise<void>;
/**
 * 隔离沙箱存储适配器：所有落盘操作强校验根边界并提供按存档键串行互斥锁。
 */
export declare class StorageAdapter {
    readonly rootDir: string;
    private readonly mutex;
    constructor(rootDir: string);
    resolve(...segments: string[]): string;
    withLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T>;
    readText(relPath: string, fallback?: string): Promise<string>;
    writeText(relPath: string, content: string): Promise<void>;
    readJson<T>(relPath: string, fallback: T): Promise<T>;
    writeJson(relPath: string, value: unknown): Promise<void>;
    appendJsonl(relPath: string, record: unknown): Promise<void>;
}
//# sourceMappingURL=storage-adapter.d.ts.map