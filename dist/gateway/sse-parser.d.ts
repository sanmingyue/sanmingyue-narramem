import type { TokenUsage, ToolCall } from './types.js';
export declare function diagnoseStopReason(reason: string, halfTruncated?: boolean): string;
/**
 * 增量拼接流式 tool_calls（兼容标准 OpenAI index 增量与 Gemini/中转站多并行工具复用 index=0 的场景）：
 * - 若带新 `id` 且与目标槽位已有 `id` 不同，自动追加新槽位（绝不把多个并行工具名拼成 `read_guideread_guide`）；
 * - 若不带 `id` 但目标槽位已有完整名称与完整 JSON 参数且新片又传来 `function.name`，也自动另起新槽位。
 */
export declare function mergeToolCallDelta(acc: ToolCall[], piece: Record<string, any>): void;
export interface ParsedSseResult {
    content: string;
    thinking: string;
    toolCalls: ToolCall[];
    finishReason: string;
    usage: TokenUsage;
    streamError: string;
}
/**
 * 健壮 OpenAI 兼容 SSE 流解析器：
 * - 正确处理 UTF-8 多字节字符跨 chunk 切割；
 * - 兼容 reasoning_content / reasoning / thought 思考字段；
 * - 实时增量回调 deltaText 与 thinkText；
 * - 捕获流内嵌 error 对象与最终 usage / finish_reason。
 */
export declare function consumeOpenAiSse(body: ReadableStream<Uint8Array>, callbacks?: {
    onThink?: (delta: string) => void;
    onDelta?: (delta: string) => void;
}): Promise<ParsedSseResult>;
/**
 * 剥离常见思考标签（<thinking>...</thinking> / <thought>...</thought>，含截断未闭合块）。
 */
export declare function stripThinkingTags(text: string): string;
//# sourceMappingURL=sse-parser.d.ts.map