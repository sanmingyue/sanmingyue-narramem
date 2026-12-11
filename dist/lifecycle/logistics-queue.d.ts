import { type TypedEventBus } from '@narramem/shared';
import type { AgentTarget } from '../gateway/types.js';
import type { StUserDirectories } from '../kernel/paths.js';
export type LifecycleJobKind = 'dream' | 'compact' | 'tidy' | 'persona' | 'advance' | 'offwriter';
export interface ActiveTaskInfo {
    kind: LifecycleJobKind;
    startedAt: string;
    turn: number;
}
export interface LifecycleRunContext {
    saveKey: string;
    saveDir: string;
    worldDir: string;
    turn: number;
    userRole: string;
    userDirs?: StUserDirectories;
    userNarramemRoot?: string;
    targetOverride?: Omit<AgentTarget, 'agentId'>;
}
/**
 * M07 轨 3 后勤串行队列管理器：
 * - 按 saveKey 严格串行，绝不阻塞主写手与叙忆；
 * - 内置代次版本号（epoch）守卫：任务期间若主存档触发了 rewind / redo，落盘前立刻丢弃过期产出防幽灵脏写；
 * - 任何子任务异常仅记录至 `后台账.jsonl`，绝不拖垮主流程或其他子任务。
 */
export declare class LogisticsQueue {
    private readonly eventBus;
    private readonly mutex;
    private readonly epochs;
    private readonly active;
    private readonly tailPromises;
    constructor(eventBus: TypedEventBus);
    getEpoch(saveKey: string): number;
    bumpEpoch(saveKey: string): number;
    getActiveTask(saveKey: string): ActiveTaskInfo | null;
    cancel(saveKey: string): boolean;
    private logBg;
    /**
     * 将指定后勤任务排入该存档的串行队尾，返回执行完成后的摘要。
     */
    enqueue(ctx: LifecycleRunContext, kinds: LifecycleJobKind[], opts?: {
        force?: boolean;
    }): Promise<Array<{
        kind: LifecycleJobKind;
        ran: boolean;
        summary: string;
        discarded?: boolean;
    }>>;
    private runSingleGuarded;
}
//# sourceMappingURL=logistics-queue.d.ts.map