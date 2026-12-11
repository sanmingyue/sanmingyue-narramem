import { type SceneMeta } from '@narramem/vars-core';
export interface LandAllResult {
    landed: string[];
    warnings: string[];
}
export declare function readSceneMeta(saveDir: string): Promise<SceneMeta>;
export declare function readSceneNow(saveDir: string): Promise<string>;
export declare function readPresentNames(saveDir: string): Promise<string[]>;
/**
 * 15 步强顺序落盘核心（零 Token 建档 turn=0 与每轮叙忆并发合并共用此唯一入口）。
 * 调用方必须已持有 `ArchiveLock`！
 */
export declare function landAll(saveDir: string, turn: number, rawBlocksText: string, opts: {
    userRole: string;
    worldDir?: string;
}): Promise<LandAllResult>;
//# sourceMappingURL=scribe-lander.d.ts.map