export declare const SNAP_KEEP = 60;
/** 纯单人 18 项核心状态快照部件（已移除联机专用目录） */
export declare const SNAP_PARTS: readonly ["scene.md", "characters", "timeline", "记忆", "性爱", "连锁.md", "连锁", "知情.md", "pending.md", "要你定.md", "元指令.md", "变量.json", "卡存.json", "外观", "梦呓.md", "梦呓.签", "推进", "场外"];
declare const LEDGER_FILES: readonly ["正文账.jsonl", "状态账.jsonl", "变量账.jsonl", "后台账.jsonl"];
export declare function padTurn(turn: number): string;
export declare function turnBodyPath(saveDir: string, turn: number): string;
export declare function turnInputPath(saveDir: string, turn: number): string;
export declare function turnNarrPath(saveDir: string, turn: number): string;
export declare function listTurnNumbers(saveDir: string): Promise<number[]>;
export declare function nextTurnNumber(saveDir: string): Promise<number>;
export declare function preSignalVarPath(saveDir: string, turn: number): string;
export declare function backupVarsBeforeSignal(saveDir: string, turn: number): Promise<void>;
export declare function snapState(saveDir: string, turn: number): Promise<void>;
export declare function restoreState(saveDir: string, turn: number): Promise<boolean>;
export interface VersionMetaItem {
    n: number;
    ts: string;
    elapsedMs: number;
    chars: number;
    model: string;
    tier: number;
    stopDiagnosis: string;
}
export interface VersionMetaFile {
    current: number;
    list: VersionMetaItem[];
}
export declare function saveVersion(saveDir: string, turn: number, bodyText: string, metaItem: Omit<VersionMetaItem, 'n' | 'ts' | 'chars'>): Promise<VersionMetaFile>;
export declare function listVersions(saveDir: string, turn: number): Promise<VersionMetaFile>;
/**
 * 读取某一轮当前选中版本落盘时记录的真实档位（无记录时返回 0），用于补算历史轮次时还原原档位。
 */
export declare function readTurnTier(saveDir: string, turn: number): Promise<number>;
export declare function pickVersion(saveDir: string, turn: number, nth: number): Promise<string>;
export declare function dropVersions(saveDir: string, turn: number): Promise<void>;
export declare function markScribeRunning(saveDir: string, turn: number): Promise<void>;
export declare function clearScribeRunning(saveDir: string): Promise<void>;
export declare function recoverInterruptedScribe(saveDir: string): Promise<number | null>;
export declare function readStaleQueue(saveDir: string): Promise<Array<{
    turn: number;
    why: string;
}>>;
export declare function markStale(saveDir: string, turn: number, why: string): Promise<void>;
export declare function clearStale(saveDir: string, turn: number): Promise<void>;
export declare function appendLedger(saveDir: string, ledger: (typeof LEDGER_FILES)[number], entry: Record<string, unknown>): Promise<void>;
/**
 * 撤销最新一轮（当这一轮没发生过）：恢复 `快照/T{N}`，删本轮全部产物与账本。
 */
export declare function eraseTurn(saveDir: string, turn: number): Promise<void>;
/**
 * 退回至第 `targetTurn` 轮结算完的干净态：
 * 恢复 `快照/T{targetTurn + 1}`，递归删除所有 `> targetTurn` 的正文、版本、插画、快照与账本行。
 */
export declare function rewindTo(saveDir: string, targetTurn: number): Promise<{
    restored: boolean;
    removedTurns: number[];
}>;
export {};
//# sourceMappingURL=snapshot-manager.d.ts.map