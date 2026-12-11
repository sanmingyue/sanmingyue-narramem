import type { AgentTarget } from '../gateway/types.js';
import type { StUserDirectories } from '../kernel/paths.js';
export declare const ADVANCE_MAX_CONTINUE = 3;
export interface OffscreenEntry {
    ts: string;
    turn: number;
    title: string;
    body: string;
}
export interface OffscreenIndex {
    characters: Record<string, {
        count: number;
        lastTurn: number;
        updatedAt: string;
    }>;
}
export interface BedLayerSummary {
    currentScene: string;
    characters: Array<{
        name: string;
        overview: string;
        parts: Array<{
            part: string;
            content: string;
        }>;
    }>;
}
/**
 * 场外推进安全过滤：硬拦截所有针对「在场人物」与「玩家本人」的【角色·X】与变量行，
 * 确保离场后台线绝不越界污染当前正面对话的舞台状态。
 */
export declare function filterOffscreenAdvanceOutput(rawText: string, blockedNames: readonly string[]): {
    safeText: string;
    blocked: string[];
};
/**
 * 场外推进（由世界书 `type: 推进` 卡片激活）：支持 `【完】` 断尾自动续写（最多 3 次）与在场硬拦截。
 */
export declare function maybeRunAdvance(opts: {
    saveDir: string;
    worldDir: string;
    turn: number;
    userRole: string;
    force?: boolean;
    userDirs?: StUserDirectories;
    userNarramemRoot?: string;
    targetOverride?: Omit<AgentTarget, 'agentId'>;
    signal?: AbortSignal;
}): Promise<{
    ran: boolean;
    summary: string;
    blocked: string[];
}>;
/**
 * 场外写手 / 风月录（由世界书 `type: 场外` 卡片激活）：产独立第二正文流 `场外/{名}.jsonl` + `_索引.json`。
 */
export declare function maybeRunOffwriter(opts: {
    saveDir: string;
    worldDir: string;
    turn: number;
    userRole: string;
    force?: boolean;
    userDirs?: StUserDirectories;
    userNarramemRoot?: string;
    targetOverride?: Omit<AgentTarget, 'agentId'>;
    signal?: AbortSignal;
}): Promise<{
    ran: boolean;
    summary: string;
}>;
export declare function readOffscreenIndex(saveDir: string): Promise<OffscreenIndex>;
export declare function readOffscreenEntries(saveDir: string, charName: string, page?: number, pageSize?: number): Promise<{
    total: number;
    page: number;
    items: OffscreenEntry[];
}>;
/**
 * 读取性爱三层表（`性爱/当前.md` + `性爱/{名}.md` + `性爱/{名}/{部位}.md`）供前端抽屉查看。
 */
export declare function readBedLayers(saveDir: string): Promise<BedLayerSummary>;
//# sourceMappingURL=offscreen.d.ts.map