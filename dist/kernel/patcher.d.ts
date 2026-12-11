export declare const SENTINEL_START = "// [NARRAMEM-TAKEOVER:START]";
export declare const SENTINEL_END = "// [NARRAMEM-TAKEOVER:END]";
export interface TakeoverStateFile {
    enabled: boolean;
    mode: 'single-pin' | 'parallel' | 'disabled';
    updatedAt: string;
}
export interface PatchManifest {
    version: 1;
    target: string;
    backupFile: string;
    originalSha256: string;
    patchedSha256: string;
    stVersion: string;
    appliedAt: string;
}
export interface EnableTakeoverResult {
    ok: true;
    alreadyPatched: boolean;
    needsRestart: boolean;
    manifest: PatchManifest;
}
export interface DisableTakeoverResult {
    ok: true;
    restoreMode: 'byte-exact' | 'sentinel-strip' | 'already-clean';
    needsRestart: boolean;
    restoredSha256: string;
    warning?: string;
}
export interface VerifyTakeoverResult {
    enabled: boolean;
    mode: 'single-pin' | 'parallel' | 'disabled';
    hasSentinel: boolean;
    hasManifest: boolean;
    hasBackup: boolean;
    integrity: 'clean' | 'patched-intact' | 'st-upgraded-with-sentinel' | 'corrupted-backup';
    currentSha256: string;
    manifest: PatchManifest | null;
}
export declare function buildInjectBlock(eol: '\r\n' | '\n'): string;
/**
 * 启用单针底层启动接管：
 * 1. 计算原 src/server-main.js SHA-256 并写入完整原字节备份；
 * 2. 在 app.get('/', ...) 前注入带 try/catch 防崩护栏的 3 行哨兵块；
 * 3. 记录 patch-manifest.json 与 takeover.json。
 */
export declare function enableTakeover(stRoot: string, dataRoot?: string): Promise<EnableTakeoverResult>;
/**
 * 关闭底层接管并 100% 还原 SillyTavern 原版文件：
 * - 若文件哈希与 patchedSha256 一致且备份校验通过：执行 100% 字节级还原 (byte-exact)；
 * - 若期间用户升级过 ST 导致哈希变更：严禁覆盖旧备份，改用哨兵块精准剥离 (sentinel-strip)。
 */
export declare function disableAndRestoreTakeover(stRoot: string, dataRoot?: string): Promise<DisableTakeoverResult>;
export declare function verifyTakeover(stRoot: string, dataRoot?: string): Promise<VerifyTakeoverResult>;
//# sourceMappingURL=patcher.d.ts.map