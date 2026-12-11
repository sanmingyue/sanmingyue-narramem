import type { AgentTarget } from '../gateway/types.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { type StudioStreamEvent } from './studio-toolbox.js';
export type { StudioStreamEvent } from './studio-toolbox.js';
export declare const STUDIO_MAX_STEPS = 16;
export declare const STUDIO_SUB_MAX_STEPS = 8;
export interface ParsedStudioCommand {
    kind: '列' | '读' | '搜' | '教程' | '原卡' | '体检' | '写卡' | '改' | '追加' | '删' | '简介' | '派' | '建卡';
    arg: string;
    body: string;
    replaceTarget?: string;
    replaceWith?: string;
    replacePairs?: Array<{
        oldText: string;
        newText: string;
    }>;
}
export interface ParsedStudioOutput {
    complete: boolean;
    commands: ParsedStudioCommand[];
    replyText: string;
}
/**
 * 纯文本 `《指令》` 协议解析器（零 Function Calling 依赖，任意模型稳定工作）：
 * - 必须以 `《完》` 结尾，否则标记 `complete: false` 拒落盘防截断脏写；
 * - 支持块级指令 `《写卡:路径》...《/写卡》`、`《改:路径》...《/改》`、`《追加:路径》...《/追加》`、`《简介》...《/简介》`；
 * - 支持单行指令 `《列》`、`《读:路径》`、`《搜:词》`、`《教程:名》`、`《原卡:词》`、`《体检》`、`《删:路径》`、`《建卡:卡名|简介》`、`《派:模块名|任务》`。
 */
export declare function parseStudioCommands(rawText: string): ParsedStudioOutput;
export interface RunStudioChatParams {
    userNarramemRoot: string;
    userDirs?: StUserDirectories;
    worldName: string;
    userMessage: string;
    /** 作者当前在中栏打开查看的文件（自动带入上下文） */
    watchingFile?: string;
    /** 作者在编辑器中鼠标选中的文本片段 */
    selectedText?: string;
    /** 作者上传的文本参考附件 */
    attachments?: Array<{
        name: string;
        content: string;
    }>;
    /** 写前确认模式：先暂存红绿 Diff 草案，由作者点确认再落盘 */
    confirmBeforeWrite?: boolean;
    /** 按次模式可选套用的玩家酒馆预设壳（留空则用标准写卡壳） */
    presetShellName?: string;
    /** 分步任务隔离模式：不带入旧聊天历史，防止老卡转化反复累加炸 Token */
    freshContext?: boolean;
    targetOverride?: Omit<AgentTarget, 'agentId'>;
    signal?: AbortSignal;
}
/**
 * 按次兼容伪 Agent 主循环（Generator，实时产出步骤事件供伪 IDE 展示动作轨迹与 Diff）。
 */
export declare function runStudioChatTurn(params: RunStudioChatParams): AsyncGenerator<StudioStreamEvent>;
//# sourceMappingURL=write-card-agent.d.ts.map