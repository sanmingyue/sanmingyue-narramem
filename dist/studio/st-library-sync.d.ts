import { type StUserDirectories } from '../kernel/paths.js';
export declare const NARRAMEM_ST_TAG_ID = "narramem-native-tag";
export declare const NARRAMEM_ST_TAG_NAME = "\u53D9\u5FC6";
export declare const NARRAMEM_ST_TAG_COLOR = "rgba(199, 152, 82, 1)";
export interface StLibraryCardInfo {
    fileName: string;
    name: string;
    summary: string;
    kind: 'narramem' | 'st_legacy';
    worldName?: string;
    hasLosslessBundle: boolean;
    alreadyInWorlds: boolean;
    avatarUrl: string;
    tags: string[];
    mtimeMs: number;
    legacyFeatures?: {
        hasMvu: boolean;
        hasEjs: boolean;
        hasRegexScripts: boolean;
        hasTavernHelperScripts: boolean;
    };
}
export declare function stLibraryPngFileName(worldName: string): string;
/**
 * 将叙忆世界书无损打包为标准 ST V2+V3 PNG 并直接写入 SillyTavern 原生角色卡库 `data/<user>/characters/`，
 * 同时挂上金色「叙忆」标签。
 */
export declare function syncWorldToStLibrary(worldDir: string, worldName: string, userDirs?: StUserDirectories): Promise<{
    synced: boolean;
    fileName: string;
    filePath?: string;
    reason?: string;
}>;
/**
 * 扫描原生 SillyTavern 角色卡库 `data/<user>/characters/*.png`，区分叙忆原生卡与传统酒馆老卡。
 */
export declare function listStLibraryCards(userDirs: StUserDirectories | undefined, existingWorldNames: Set<string>): Promise<StLibraryCardInfo[]>;
/**
 * 导入任意 PNG Buffer 到叙忆世界书目录：
 * - 若 PNG 内含 `extensions.narramem.files` 无损包，则 100% 无损还原全部多文件 + 封面图；
 * - 否则按传统 ST 老卡精准拆包（保留原卡 `_原卡.json` 与 `_待转化/` 供伪 IDE 转化）。
 */
export declare function importPngBufferSmart(pngBuf: Buffer, worldsRoot: string, preferredWorldName?: string): Promise<{
    worldName: string;
    lossless: boolean;
    readyToPlay: boolean;
    filesWritten: string[];
    report?: unknown;
}>;
/**
 * 直接从原生 SillyTavern 角色卡库 `data/<user>/characters/<fileName>` 一键导入到叙忆世界书。
 */
export declare function importFromStLibraryFile(fileName: string, userDirs: StUserDirectories | undefined, worldsRoot: string, preferredWorldName?: string): Promise<{
    worldName: string;
    lossless: boolean;
    readyToPlay: boolean;
    filesWritten: string[];
    report?: unknown;
}>;
//# sourceMappingURL=st-library-sync.d.ts.map