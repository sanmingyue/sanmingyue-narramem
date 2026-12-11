import type { AgentTarget } from '../gateway/types.js';
import type { StUserDirectories } from '../kernel/paths.js';
export declare const DREAM_FILE = "\u68A6\u5453.md";
export declare const DREAM_SIGN_FILE = "\u68A6\u5453.\u7B7E";
export declare const DREAM_EVERY = 4;
export declare const DREAM_MAX_CHARS = 60000;
export declare const DREAM_NO_EVIDENCE = "\u6CA1\u6807\u8F6E\u6B21";
export declare const DREAM_BLOCKS: readonly ["说话", "身体", "情绪", "做事", "基础信息", "他怎样理解事情", "他怎样开口做事", "边界"];
export declare const DREAM_LEVELS: readonly ["他说过", "反复这样", "像是这样"];
export interface DreamRow {
    block: string;
    cells: string[];
    evidence: string;
    level: string;
    locked: boolean;
    tombstone: boolean;
}
export interface DreamDoc {
    mode: '读懂你' | '演好你';
    done: boolean;
    turn: number;
    emptyCount: number;
    rows: DreamRow[];
    exists: boolean;
}
/**
 * 1:1 移植 `_dream_row`：从两头向内剥离标记/稳度/凭据与分块，容忍模型把凭据和稳度顺序写反。
 */
export declare function parseDreamRow(line: string): DreamRow | null;
export declare function formatDreamRow(row: DreamRow): string;
export declare function readDream(saveDir: string, defaultMode?: '读懂你' | '演好你'): Promise<DreamDoc>;
export declare function writeDream(saveDir: string, doc: DreamDoc, turn: number): Promise<void>;
/**
 * 供写手读取的干净梦呓文本（过滤掉墓碑行与头部说明）。
 */
export declare function renderDreamForWriter(saveDir: string): Promise<string>;
/**
 * 落盘梦呓模型产出，严格执行三条铁律：
 * 1. 只增不覆写（旧条目留存，仅对未锁且同件的条目合并凭据与升级稳度）；
 * 2. 手改锁（`locked`）条目纹丝不动；`｜不要` 墓碑条目拦下所有同件重新提交；
 * 3. 连续 2 次空手才允许定稿停跑。
 */
export declare function landDreamOutput(saveDir: string, turn: number, rawOutput: string, defaultMode?: '读懂你' | '演好你'): Promise<{
    added: number;
    updated: number;
    done: boolean;
    skippedTombstone: number;
    skippedLocked: number;
}>;
export declare function collectPlayerInputs(saveDir: string, maxChars?: number): Promise<string>;
export declare function maybeRunDream(opts: {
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
/**
 * 供前端手动编辑梦呓：保存用户改过的整表并立即重新签名（或让用户勾选确认/墓碑）。
 */
export declare function saveDreamFromUi(saveDir: string, payload: {
    rows: DreamRow[];
    done?: boolean;
}): Promise<DreamDoc>;
//# sourceMappingURL=dream.d.ts.map