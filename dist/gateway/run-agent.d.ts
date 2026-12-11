import type { AgentTarget, ChatMessage, GatewayEvent, RunAgentOptions } from './types.js';
export declare function resetCapabilityCaches(): void;
/**
 * 原生 Anthropic Messages API 转换（1:1 承接新酒馆 engine_oai.py）：
 * system 提取到顶层并挂 ephemeral 缓存点；相邻同角色消息合并；工具循环内完整透传 tool_use / tool_result。
 */
export declare function buildAnthropicPayload(target: AgentTarget, messages: ChatMessage[], opts: RunAgentOptions): Record<string, unknown>;
declare function fetchModelsFromTarget(target: AgentTarget): Promise<Array<{
    id: string;
    name: string;
}>>;
export declare function testTargetConnection(target: AgentTarget): Promise<{
    ok: boolean;
    ms: number;
    count: number;
    models: Array<{
        id: string;
        name: string;
    }>;
    error?: string;
}>;
export { fetchModelsFromTarget };
/**
 * 叙忆唯一 AI 调用总入口（13+1 槽位全走此口）：
 * - SSE 流式防 60s 静默 504；
 * - 能力自动探测降级（reasoning_effort / stream_options）；
 * - 支持多轮工具调用 + 并发执行 + `deliverToolName`（如 turn_body）命中立即收工；
 * - 精准输出断因诊断，绝不把渠道报错与模型拒写混为一谈。
 */
export declare function runAgent(opts: RunAgentOptions): AsyncGenerator<GatewayEvent>;
//# sourceMappingURL=run-agent.d.ts.map