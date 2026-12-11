import type { AgentTarget } from '../gateway/types.js';
import type { StUserDirectories } from '../kernel/paths.js';
export declare const LOOK_DIR = "\u5916\u89C2";
export declare const LOOK_SOLO: readonly ["官方", "此刻", "身体", "头发", "脸", "NSFW特征"];
export declare const LOOK_SLOTS: readonly ["特征", "上身", "下身", "腿脚", "内衣", "配饰"];
export declare const LOOK_WORN: Set<string>;
export declare const STATIC_LOCKABLE: Set<string>;
export interface LookSlotValue {
    设计: string;
    可见: string;
}
export interface CharacterLookJson {
    官方?: string;
    此刻?: string;
    身体?: string;
    头发?: string;
    脸?: string;
    NSFW特征?: string;
    样子?: string;
    特征?: LookSlotValue;
    上身?: LookSlotValue;
    下身?: LookSlotValue;
    腿脚?: LookSlotValue;
    内衣?: LookSlotValue;
    配饰?: LookSlotValue;
    手改?: boolean;
    手改格?: string[];
    轮?: number;
    [key: string]: unknown;
}
export declare function lookPath(saveDir: string, name: string): string;
export declare function readLook(saveDir: string, name: string): Promise<CharacterLookJson>;
export declare function writeLook(saveDir: string, name: string, data: CharacterLookJson): Promise<void>;
export declare function listLookNames(saveDir: string): Promise<string[]>;
/**
 * 写手唯一允许看到的外观格：中文「样子」摘要，英文 TAG 永不污染写作上下文。
 */
export declare function readLookSummaryForWriter(saveDir: string, name: string): Promise<string>;
/**
 * 玩家在前端手改外观 JSON，自动写入 `手改格` 锁，防止后续设计师覆盖用户调好的静态设定。
 */
export declare function patchLookManually(saveDir: string, name: string, patch: Record<string, unknown>): Promise<CharacterLookJson>;
/**
 * 落盘设计师输出的【外观·X】或开局【人物TAG·X】，严格尊重 `手改格` 锁。
 */
export declare function landLookBlock(saveDir: string, turn: number, charName: string, body: string, initial?: boolean): Promise<string>;
/**
 * 把某角色外观格式化为插画导演专用材料：**只暴露「可见」状态，绝不暴露被遮住的「设计」**。
 */
export declare function renderLookForIllus(saveDir: string, name: string): Promise<string>;
export declare function maybeRunDesigner(opts: {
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
    landed: string[];
}>;
//# sourceMappingURL=designer.d.ts.map