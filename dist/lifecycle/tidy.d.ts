import type { AgentTarget } from '../gateway/types.js';
import type { StUserDirectories } from '../kernel/paths.js';
export declare const TIDY_EVERY = 10;
export interface TidyLedgerRow {
    ts: number;
    op: string;
    ok: boolean;
    detail: string;
    files?: string[];
}
export declare function readTidyLedger(saveDir: string, runs?: number): Promise<TidyLedgerRow[]>;
export declare function canRollbackTidy(saveDir: string): Promise<boolean>;
/**
 * 整理前备份全部 18 个 SNAP_PARTS 至 `整理/回滚/`，支持一键整次回滚（正文不动）。
 */
export declare function saveTidyRollback(saveDir: string): Promise<void>;
export declare function rollbackTidyOnce(saveDir: string): Promise<boolean>;
/**
 * 1:1 移植两步哨兵替换：支持「简称 -> 全名」（如 `小雨 -> 陈小雨`），彻底防止产生 `陈陈小雨`。
 */
export declare function replaceNameReferences(saveDir: string, fromName: string, toName: string): Promise<string[]>;
/**
 * 工具 1：改名（同步移动角色卡、记忆、性爱表与全部引用）。
 */
export declare function tidyRenameChar(saveDir: string, fromName: string, toName: string): Promise<string>;
/**
 * 工具 2：合并人（将 duplicate 合并进 target，原件归档至 `整理/原件/`，同步替换全部引用）。
 */
export declare function tidyMergeChars(saveDir: string, duplicateName: string, targetName: string): Promise<string>;
/**
 * 工具 3：精准删除某档案中的过期/重复行（仅限白名单目录）。
 */
export declare function tidyDeleteLine(saveDir: string, relFile: string, needle: string): Promise<string>;
/**
 * 工具 4：压缩合并某角色早期多条记忆为一句话。
 */
export declare function tidyCompressMemory(saveDir: string, charName: string, oldSnippets: string[], mergedLine: string): Promise<string>;
export declare function maybeRunTidy(opts: {
    saveDir: string;
    turn: number;
    force?: boolean;
    userDirs?: StUserDirectories;
    userNarramemRoot?: string;
    targetOverride?: Omit<AgentTarget, 'agentId'>;
    signal?: AbortSignal;
}): Promise<{
    ran: boolean;
    summary: string;
}>;
//# sourceMappingURL=tidy.d.ts.map