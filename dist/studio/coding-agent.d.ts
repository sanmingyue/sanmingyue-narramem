/**
 * 叙忆（Narramem）内置轻量真 Coding Agent 写卡引擎
 * - 零外部 CLI 依赖，直接复用玩家配好的 API 渠道与 `runAgent` 原生 OpenAI `tools` 多轮循环；
 * - 路径严格锁死在当前卡目录沙箱内，通过 `StudioToolbox` 提供 11 个原子 IDE 写卡工具；
 * - 玩家在伪 IDE 右栏用大白话聊天，Agent 自主读《写卡必读》→ 建卡/读老卡 → 写/改文件 → 跑体检自修 → 同步至酒馆卡库。
 */
import type { AgentTarget, ToolDef } from '../gateway/types.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { type StudioStreamEvent } from './studio-toolbox.js';
export declare const CODING_AGENT_MAX_ROUNDS = 18;
export declare const STUDIO_CODING_TOOLS: ToolDef[];
export interface RunCodingAgentParams {
    userNarramemRoot: string;
    userDirs?: StUserDirectories;
    /** 允许为空字符串（代表还没选卡，自由聊创意，AI 可自动调用 create_card 建卡） */
    worldName: string;
    userMessage: string;
    watchingFile?: string;
    selectedText?: string;
    attachments?: Array<{
        name: string;
        content: string;
    }>;
    confirmBeforeWrite?: boolean;
    /** 分步任务隔离模式：不带入旧聊天历史，避免老卡大上下文累积炸 Token */
    freshContext?: boolean;
    targetOverride?: Omit<AgentTarget, 'agentId'>;
    signal?: AbortSignal;
}
/**
 * 运行一轮内置真 Coding Agent 写卡对话（实时流式输出步骤、工具动作与文件变化事件）。
 */
export declare function runStudioCodingAgentTurn(params: RunCodingAgentParams): AsyncGenerator<StudioStreamEvent>;
//# sourceMappingURL=coding-agent.d.ts.map