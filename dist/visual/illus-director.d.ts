import { type TypedEventBus } from '@narramem/shared';
import type { AgentTarget } from '../gateway/types.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { type IllusBlock } from './nai-payload.js';
export declare const ILLUS_DIR = "\u63D2\u753B";
export declare function illusPrimaryPath(saveDir: string, turn: number): string;
export declare function illusMorePath(saveDir: string, turn: number): string;
export declare function readIllusList(saveDir: string, turn: number): Promise<IllusBlock[]>;
export declare function savePrimaryIllus(saveDir: string, turn: number, block: IllusBlock): Promise<IllusBlock>;
export declare function saveMoreIllus(saveDir: string, turn: number, blocks: IllusBlock[], overwrite?: boolean): Promise<IllusBlock[]>;
export declare function deleteIllusBlock(saveDir: string, turn: number, idx: number, seed?: number): Promise<{
    deleted: boolean;
    blocks: IllusBlock[];
}>;
export declare function formatParagraphsForIllus(body: string): string;
export declare function formatExistingIllusSummary(existing: IllusBlock[]): string;
export declare function updateIllusSeed(saveDir: string, turn: number, idx: number, newSeed: number, origSeed?: number): Promise<boolean>;
/**
 * 自动单张插画导演（按面板 `插画: 普通/POV` 决定是否生成，落盘瞬间定死随机 seed）。
 */
export declare function maybeRunAutoIllus(opts: {
    saveDir: string;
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
    block?: IllusBlock;
}>;
/**
 * 手点生成 1~3 幕多张插画提示词（追加写入 `插画/T{N}_多.json`，不覆盖已有插画，并喂入已画清单防重复）。
 */
export declare function generateMoreIllusBlocks(opts: {
    saveDir: string;
    turn: number;
    userRole: string;
    count?: number;
    userDirs?: StUserDirectories;
    userNarramemRoot?: string;
    targetOverride?: Omit<AgentTarget, 'agentId'>;
    signal?: AbortSignal;
}): Promise<{
    added: IllusBlock[];
    blocks: IllusBlock[];
}>;
export interface VisualTaskContext {
    saveKey: string;
    saveDir: string;
    turn: number;
    userRole: string;
    userDirs?: StUserDirectories;
    userNarramemRoot?: string;
}
/**
 * 轨 2 视觉队列：先设计师后插画，与轨 1 叙忆完全隔离；遇到 redo/rewind 自动掐断过期任务。
 */
export declare class VisualQueue {
    private readonly eventBus;
    private readonly mutex;
    private readonly active;
    constructor(eventBus: TypedEventBus);
    getActive(saveKey: string): {
        turn: number;
        stage: string;
    } | null;
    cancel(saveKey: string): boolean;
    scheduleTurnVisual(ctx: VisualTaskContext): Promise<void>;
}
//# sourceMappingURL=illus-director.d.ts.map