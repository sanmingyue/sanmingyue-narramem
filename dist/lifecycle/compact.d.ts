import type { AgentTarget } from '../gateway/types.js';
import type { StUserDirectories } from '../kernel/paths.js';
export declare const COMPACT_CHAR_THRESHOLD = 15000;
export declare const COMPACT_KEEP_RECENT = 10;
export declare const COMPACT_MIN_COLD_TURNS = 5;
export interface TimelineEntryFile {
    file: string;
    turn: number;
    content: string;
}
export declare function listSingleTurnTimelines(saveDir: string): Promise<TimelineEntryFile[]>;
/**
 * 仅统计尚未压缩的热单轮时间线字数（排除 T000 开场与已压缩历史区间文件），
 * 防止百轮长局因已归档区间字数超阈值而退化为每 5~6 轮反复重压。
 */
export declare function uncompactedTimelineChars(singles: TimelineEntryFile[]): number;
export declare function totalTimelineChars(saveDir: string): Promise<number>;
/**
 * 将压缩摘要写入 `timeline/{from}-{to}.md` 并把已压缩的单轮原件归档至 `timeline/原件/`（永不丢原件）。
 */
export declare function applyCompactResult(saveDir: string, coldEntries: TimelineEntryFile[], summaryMarkdown: string): Promise<{
    rangeFile: string;
    archivedCount: number;
}>;
export declare function maybeRunCompact(opts: {
    saveDir: string;
    force?: boolean;
    userDirs?: StUserDirectories;
    userNarramemRoot?: string;
    targetOverride?: Omit<AgentTarget, 'agentId'>;
    signal?: AbortSignal;
}): Promise<{
    ran: boolean;
    summary: string;
}>;
//# sourceMappingURL=compact.d.ts.map