const INCOMPLETE_REASONS = {
    length: '写到了长度上限',
    max_tokens: '写到了长度上限',
    model_length: '写到了长度上限',
    content_filter: '被内容过滤拦截',
    safety: '被内容过滤拦截',
    prohibited_content: '被内容过滤拦截',
    blocklist: '被内容过滤拦截',
    spii: '被内容过滤拦截',
    recitation: '被内容过滤拦截',
    refusal: '模型明确拒写',
};
export function diagnoseStopReason(reason, halfTruncated = false) {
    const key = String(reason || '').trim().toLowerCase();
    if (key && key in INCOMPLETE_REASONS) {
        return `${INCOMPLETE_REASONS[key]}（${reason}）`;
    }
    return halfTruncated ? '传回来的正文断在半截' : '';
}
/**
 * 增量拼接流式 tool_calls（兼容标准 OpenAI index 增量与 Gemini/中转站多并行工具复用 index=0 的场景）：
 * - 若带新 `id` 且与目标槽位已有 `id` 不同，自动追加新槽位（绝不把多个并行工具名拼成 `read_guideread_guide`）；
 * - 若不带 `id` 但目标槽位已有完整名称与完整 JSON 参数且新片又传来 `function.name`，也自动另起新槽位。
 */
export function mergeToolCallDelta(acc, piece) {
    const pieceId = piece.id ? String(piece.id) : '';
    const fn = piece.function && typeof piece.function === 'object' ? piece.function : null;
    let slot;
    if (pieceId) {
        slot = acc.find((t) => t.id === pieceId);
        if (!slot) {
            const idx = typeof piece.index === 'number' && piece.index >= 0 ? piece.index : acc.length;
            const cand = acc[idx];
            if (cand && !cand.id && !cand.function.name) {
                slot = cand;
            }
            else {
                slot = { id: pieceId, type: 'function', function: { name: '', arguments: '' } };
                if (idx >= acc.length) {
                    while (acc.length < idx) {
                        acc.push({ id: '', type: 'function', function: { name: '', arguments: '' } });
                    }
                    acc.push(slot);
                }
                else {
                    // 中转站并行工具复用已有 index（如全填 index=0），安全追加到队尾不覆写已有槽位
                    acc.push(slot);
                }
            }
        }
    }
    else {
        const idx = typeof piece.index === 'number' && piece.index >= 0 ? piece.index : Math.max(acc.length - 1, 0);
        while (acc.length <= idx) {
            acc.push({ id: '', type: 'function', function: { name: '', arguments: '' } });
        }
        const cand = acc[idx];
        const trimmedArgs = cand.function.arguments.trim();
        const looksCompleteJson = trimmedArgs.startsWith('{') && trimmedArgs.endsWith('}');
        if (fn?.name && cand.function.name && looksCompleteJson) {
            slot = { id: '', type: 'function', function: { name: '', arguments: '' } };
            acc.push(slot);
        }
        else {
            slot = cand;
        }
    }
    if (pieceId)
        slot.id = pieceId;
    if (piece.type)
        slot.type = 'function';
    if (piece.extra_content && typeof piece.extra_content === 'object') {
        slot.extra_content = { ...(slot.extra_content || {}), ...piece.extra_content };
    }
    if (fn) {
        if (fn.name)
            slot.function.name += String(fn.name);
        if (fn.arguments)
            slot.function.arguments += String(fn.arguments);
    }
}
/**
 * 健壮 OpenAI 兼容 SSE 流解析器：
 * - 正确处理 UTF-8 多字节字符跨 chunk 切割；
 * - 兼容 reasoning_content / reasoning / thought 思考字段；
 * - 实时增量回调 deltaText 与 thinkText；
 * - 捕获流内嵌 error 对象与最终 usage / finish_reason。
 */
export async function consumeOpenAiSse(body, callbacks = {}) {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let content = '';
    let thinking = '';
    const toolCalls = [];
    let finishReason = '';
    let streamError = '';
    const usage = { prompt_tokens: 0, completion_tokens: 0 };
    const processLine = (rawLine) => {
        const line = rawLine.trim();
        if (!line || line.startsWith(':'))
            return;
        if (!line.startsWith('data:')) {
            // 某些中转站遇到 200 但直接吐裸 JSON error
            if (line.startsWith('{') && line.includes('"error"')) {
                try {
                    const obj = JSON.parse(line);
                    if (obj?.error) {
                        streamError = typeof obj.error === 'string' ? obj.error : obj.error.message || JSON.stringify(obj.error);
                    }
                }
                catch {
                    // ignore
                }
            }
            return;
        }
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]')
            return;
        let chunk;
        try {
            chunk = JSON.parse(dataStr);
        }
        catch {
            return;
        }
        if (chunk?.error) {
            streamError =
                typeof chunk.error === 'string' ? chunk.error : chunk.error.message || JSON.stringify(chunk.error);
            return;
        }
        if (chunk?.usage && typeof chunk.usage === 'object') {
            usage.prompt_tokens = Number(chunk.usage.prompt_tokens ?? usage.prompt_tokens) || 0;
            usage.completion_tokens = Number(chunk.usage.completion_tokens ?? usage.completion_tokens) || 0;
            const cacheRead = chunk.usage.prompt_tokens_details?.cached_tokens ??
                chunk.usage.cache_read_input_tokens ??
                undefined;
            if (typeof cacheRead === 'number')
                usage.cache_read_tokens = cacheRead;
            const reasoningTok = chunk.usage.completion_tokens_details?.reasoning_tokens;
            if (typeof reasoningTok === 'number')
                usage.reasoning_tokens = reasoningTok;
        }
        const choice = Array.isArray(chunk?.choices) ? chunk.choices[0] : null;
        if (!choice)
            return;
        if (choice.finish_reason) {
            finishReason = String(choice.finish_reason);
        }
        const delta = choice.delta || choice.message;
        if (!delta || typeof delta !== 'object')
            return;
        const thinkPiece = delta.reasoning_content ?? delta.reasoning ?? delta.thought;
        if (typeof thinkPiece === 'string' && thinkPiece.length > 0) {
            thinking += thinkPiece;
            callbacks.onThink?.(thinkPiece);
        }
        if (typeof delta.content === 'string' && delta.content.length > 0) {
            content += delta.content;
            callbacks.onDelta?.(delta.content);
        }
        if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
                if (tc && typeof tc === 'object')
                    mergeToolCallDelta(toolCalls, tc);
            }
        }
    };
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done)
                break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? '';
            for (const ln of lines)
                processLine(ln);
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
            for (const ln of buffer.split(/\r?\n/))
                processLine(ln);
        }
    }
    finally {
        reader.releaseLock();
    }
    return { content, thinking, toolCalls, finishReason, usage, streamError };
}
/**
 * 剥离常见思考标签（<thinking>...</thinking> / <thought>...</thought>，含截断未闭合块）。
 */
export function stripThinkingTags(text) {
    let out = String(text || '');
    out = out.replace(/<(thinking|thought|reasoning)>[\s\S]*?<\/\1>/gi, '');
    out = out.replace(/<(thinking|thought|reasoning)>[\s\S]*$/gi, '');
    out = out.replace(/<!--[\s\S]*?-->/g, '');
    return out.replace(/\n{3,}/g, '\n\n').trim();
}
//# sourceMappingURL=sse-parser.js.map