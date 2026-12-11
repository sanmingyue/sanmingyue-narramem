import { NarramemError } from '@narramem/shared';
import { consumeOpenAiSse, diagnoseStopReason } from './sse-parser.js';
import { resolveAgentTarget } from './st-bridge.js';
/** 进程级端点能力降级缓存：同一端点+模型首次碰壁即记住，不反复 400 */
const noReasoningEffortSet = new Set();
const noStreamOptionsSet = new Set();
function capabilityKey(target) {
    return `${target.baseUrl}::${target.model}`;
}
export function resetCapabilityCaches() {
    noReasoningEffortSet.clear();
    noStreamOptionsSet.clear();
}
function buildHeaders(target) {
    const headers = {
        'Content-Type': 'application/json',
    };
    if (target.isAnthropic) {
        if (target.apiKey)
            headers['x-api-key'] = target.apiKey;
        headers['anthropic-version'] = '2023-06-01';
    }
    else if (target.apiKey) {
        headers['Authorization'] = `Bearer ${target.apiKey}`;
    }
    return headers;
}
function normalizeBaseChatUrl(baseUrl, isAnthropic = false) {
    const clean = baseUrl.replace(/\/+$/, '');
    if (isAnthropic) {
        if (clean.endsWith('/messages'))
            return clean;
        if (clean.endsWith('/v1'))
            return `${clean}/messages`;
        return `${clean}/v1/messages`;
    }
    if (clean.endsWith('/chat/completions'))
        return clean;
    return `${clean}/chat/completions`;
}
/**
 * 原生 Anthropic Messages API 转换（1:1 承接新酒馆 engine_oai.py）：
 * system 提取到顶层并挂 ephemeral 缓存点；相邻同角色消息合并；工具循环内完整透传 tool_use / tool_result。
 */
export function buildAnthropicPayload(target, messages, opts) {
    const systemParts = [];
    const outMsgs = [];
    const pushBlocks = (role, blocks) => {
        const clean = blocks.filter((b) => b.type !== 'text' || String(b.text || '').trim().length > 0);
        if (clean.length === 0)
            return;
        const prev = outMsgs[outMsgs.length - 1];
        if (prev && prev.role === role) {
            prev.content.push(...clean);
        }
        else {
            outMsgs.push({ role, content: clean });
        }
    };
    for (const m of messages) {
        if (m.role === 'system') {
            if (String(m.content || '').trim())
                systemParts.push(String(m.content));
        }
        else if (m.role === 'user') {
            pushBlocks('user', [{ type: 'text', text: String(m.content || '') }]);
        }
        else if (m.role === 'assistant') {
            if (Array.isArray(m._anthropicBlocks) && m._anthropicBlocks.length > 0) {
                pushBlocks('assistant', m._anthropicBlocks);
                continue;
            }
            const blocks = [];
            if (String(m.content || '').trim()) {
                blocks.push({ type: 'text', text: String(m.content) });
            }
            for (const tc of m.tool_calls || []) {
                let inputObj = {};
                try {
                    const parsed = JSON.parse(tc.function.arguments || '{}');
                    if (parsed && typeof parsed === 'object')
                        inputObj = parsed;
                }
                catch {
                    inputObj = {};
                }
                blocks.push({
                    type: 'tool_use',
                    id: tc.id || `toolu_${Math.random().toString(36).slice(2, 10)}`,
                    name: tc.function.name,
                    input: inputObj,
                });
            }
            pushBlocks('assistant', blocks);
        }
        else if (m.role === 'tool') {
            pushBlocks('user', [
                {
                    type: 'tool_result',
                    tool_use_id: m.tool_call_id || 'toolu_unknown',
                    content: String(m.content || '（空）'),
                },
            ]);
        }
    }
    if (outMsgs.length === 0 || outMsgs[0].role !== 'user') {
        outMsgs.unshift({ role: 'user', content: [{ type: 'text', text: '（开始）' }] });
    }
    const s = opts.sampling || {};
    const payload = {
        model: target.model,
        max_tokens: typeof s.max_tokens === 'number' && s.max_tokens > 0 ? s.max_tokens : 8192,
        messages: outMsgs,
        stream: true,
    };
    if (systemParts.length > 0) {
        payload.system = [
            {
                type: 'text',
                text: systemParts.join('\n\n'),
                cache_control: { type: 'ephemeral' },
            },
        ];
    }
    if (typeof s.temperature === 'number')
        payload.temperature = s.temperature;
    if (typeof s.top_p === 'number')
        payload.top_p = s.top_p;
    if (typeof s.top_k === 'number')
        payload.top_k = s.top_k;
    if (Array.isArray(s.stop) && s.stop.length > 0)
        payload.stop_sequences = s.stop;
    if (opts.tools && opts.tools.length > 0) {
        payload.tools = opts.tools.map((t) => ({
            name: t.function.name,
            description: t.function.description || '',
            input_schema: t.function.parameters || { type: 'object', properties: {} },
        }));
    }
    return payload;
}
async function consumeAnthropicSse(body, cbs) {
    const reader = body.getReader();
    const dec = new TextDecoder('utf-8');
    let buf = '';
    let content = '';
    let finishReason = '';
    let streamError;
    const usage = { prompt_tokens: 0, completion_tokens: 0 };
    const toolAcc = new Map();
    const handleLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:'))
            return;
        const raw = trimmed.slice(5).trim();
        if (!raw || raw === '[DONE]')
            return;
        let ev;
        try {
            ev = JSON.parse(raw);
        }
        catch {
            return;
        }
        if (ev.type === 'error') {
            streamError = ev.error?.message || JSON.stringify(ev.error || ev);
            return;
        }
        if (ev.type === 'message_start' && ev.message?.usage) {
            usage.prompt_tokens += Number(ev.message.usage.input_tokens || 0);
            if (typeof ev.message.usage.cache_read_input_tokens === 'number') {
                usage.cache_read_tokens = (usage.cache_read_tokens || 0) + ev.message.usage.cache_read_input_tokens;
            }
            return;
        }
        if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
            const idx = Number(ev.index ?? toolAcc.size);
            toolAcc.set(idx, {
                id: String(ev.content_block.id || `toolu_${idx}`),
                name: String(ev.content_block.name || ''),
                args: '',
            });
            return;
        }
        if (ev.type === 'content_block_delta' && ev.delta) {
            if (ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string') {
                content += ev.delta.text;
                cbs.onDelta?.(ev.delta.text);
            }
            else if (ev.delta.type === 'thinking_delta' && typeof ev.delta.thinking === 'string') {
                cbs.onThink?.(ev.delta.thinking);
            }
            else if (ev.delta.type === 'input_json_delta' && typeof ev.delta.partial_json === 'string') {
                const idx = Number(ev.index ?? 0);
                const cur = toolAcc.get(idx);
                if (cur)
                    cur.args += ev.delta.partial_json;
            }
            return;
        }
        if (ev.type === 'message_delta') {
            if (ev.delta?.stop_reason)
                finishReason = String(ev.delta.stop_reason);
            if (ev.usage?.output_tokens)
                usage.completion_tokens += Number(ev.usage.output_tokens || 0);
        }
    };
    while (true) {
        const { done, value } = await reader.read();
        if (done)
            break;
        buf += dec.decode(value, { stream: true });
        let nl = buf.indexOf('\n');
        while (nl >= 0) {
            handleLine(buf.slice(0, nl));
            buf = buf.slice(nl + 1);
            nl = buf.indexOf('\n');
        }
    }
    if (buf.trim())
        handleLine(buf);
    const toolCalls = [...toolAcc.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => ({
        id: v.id,
        type: 'function',
        function: { name: v.name, arguments: v.args || '{}' },
    }));
    return { content, toolCalls, finishReason, usage, streamError };
}
function buildOpenAiPayload(target, messages, opts) {
    const key = capabilityKey(target);
    const payload = {
        model: target.model,
        messages: messages.map((m) => {
            const out = { role: m.role, content: m.content };
            if (m.tool_calls && m.tool_calls.length > 0)
                out.tool_calls = m.tool_calls;
            if (m.tool_call_id)
                out.tool_call_id = m.tool_call_id;
            if (m.name)
                out.name = m.name;
            return out;
        }),
        stream: true,
    };
    if (!noStreamOptionsSet.has(key)) {
        payload.stream_options = { include_usage: true };
    }
    const s = opts.sampling || {};
    if (typeof s.temperature === 'number')
        payload.temperature = s.temperature;
    if (typeof s.top_p === 'number')
        payload.top_p = s.top_p;
    if (typeof s.max_tokens === 'number' && s.max_tokens > 0)
        payload.max_tokens = s.max_tokens;
    if (typeof s.frequency_penalty === 'number')
        payload.frequency_penalty = s.frequency_penalty;
    if (typeof s.presence_penalty === 'number')
        payload.presence_penalty = s.presence_penalty;
    if (typeof s.seed === 'number')
        payload.seed = s.seed;
    if (Array.isArray(s.stop) && s.stop.length > 0)
        payload.stop = s.stop;
    const effort = s.reasoning_effort || target.reasoningEffort;
    if (effort && effort !== 'auto' && !noReasoningEffortSet.has(key)) {
        payload.reasoning_effort = effort;
    }
    if (opts.tools && opts.tools.length > 0) {
        payload.tools = opts.tools;
    }
    return payload;
}
async function fetchModelsFromTarget(target) {
    const clean = target.baseUrl
        .replace(/\/+$/, '')
        .replace(/\/chat\/completions$/, '')
        .replace(/\/messages$/, '');
    const url = target.isAnthropic && !clean.endsWith('/v1') ? `${clean}/v1/models` : `${clean}/models`;
    const res = await fetch(url, {
        method: 'GET',
        headers: buildHeaders(target),
        signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new NarramemError('CHANNEL_ERROR', `拉取模型失败（HTTP ${res.status}）：${txt.slice(0, 200)}`, 502);
    }
    const data = (await res.json());
    const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
    return rows
        .map((m) => {
        const id = typeof m === 'string' ? m : String(m?.id || '');
        return id ? { id, name: id } : null;
    })
        .filter((x) => Boolean(x))
        .sort((a, b) => a.id.localeCompare(b.id));
}
export async function testTargetConnection(target) {
    const t0 = Date.now();
    if (!target.baseUrl) {
        return { ok: false, ms: 0, count: 0, models: [], error: '未配置接口地址（Base URL）' };
    }
    if (!target.apiKey && !target.isLocal) {
        return { ok: false, ms: 0, count: 0, models: [], error: '缺少 API Key' };
    }
    try {
        const models = await fetchModelsFromTarget(target);
        return { ok: true, ms: Date.now() - t0, count: models.length, models };
    }
    catch (err) {
        return {
            ok: false,
            ms: Date.now() - t0,
            count: 0,
            models: [],
            error: err?.message || String(err),
        };
    }
}
export { fetchModelsFromTarget };
/**
 * 叙忆唯一 AI 调用总入口（13+1 槽位全走此口）：
 * - SSE 流式防 60s 静默 504；
 * - 能力自动探测降级（reasoning_effort / stream_options）；
 * - 支持多轮工具调用 + 并发执行 + `deliverToolName`（如 turn_body）命中立即收工；
 * - 精准输出断因诊断，绝不把渠道报错与模型拒写混为一谈。
 */
export async function* runAgent(opts) {
    const t0 = Date.now();
    const target = opts.targetOverride
        ? { agentId: opts.agentId, ...opts.targetOverride }
        : await resolveAgentTarget(opts.agentId, opts.userDirs, opts.userDataRoot);
    if (!target.baseUrl) {
        yield { type: 'error', text: `槽位「${opts.agentId}」未配置 API 地址，请前往设置配置渠道。` };
        return;
    }
    if (!target.model) {
        yield { type: 'error', text: `槽位「${opts.agentId}」未指定模型名称。` };
        return;
    }
    if (!target.apiKey && !target.isLocal) {
        yield { type: 'error', text: `渠道「${target.source}」缺少 API Key，请在设置中填写。` };
        return;
    }
    const maxRounds = Math.max(0, opts.toolRounds ?? 2);
    const conversation = opts.messages.map((m) => ({ ...m }));
    const totalUsage = { prompt_tokens: 0, completion_tokens: 0 };
    const stopOnSet = new Set(opts.stopOnTools || []);
    let finalContent = '';
    let finalToolCalls = [];
    let lastFinishReason = '';
    for (let round = 0; round <= maxRounds; round++) {
        const allowTools = round < maxRounds ? opts.tools : opts.deliverToolName ? opts.tools?.filter((t) => t.function.name === opts.deliverToolName) : undefined;
        const roundOpts = { ...opts, tools: allowTools };
        const capKey = capabilityKey(target);
        let response = null;
        let lastHttpErr = '';
        let lastHttpStatus = 0;
        // 最多 2 次能力自适配重试（仅针对 OAI 400 reasoning_effort / stream_options）
        for (let compatTry = 0; compatTry < 3; compatTry++) {
            const payload = target.isAnthropic
                ? buildAnthropicPayload(target, conversation, roundOpts)
                : buildOpenAiPayload(target, conversation, roundOpts);
            const url = normalizeBaseChatUrl(target.baseUrl, target.isAnthropic);
            try {
                response = await fetch(url, {
                    method: 'POST',
                    headers: buildHeaders(target),
                    body: JSON.stringify(payload),
                    signal: opts.signal,
                });
            }
            catch (err) {
                if (err?.name === 'AbortError') {
                    yield { type: 'error', text: '请求已中止' };
                    return;
                }
                yield { type: 'error', text: `连接上游失败（${target.source}）：${err?.message || String(err)}` };
                return;
            }
            if (response.ok)
                break;
            lastHttpStatus = response.status;
            lastHttpErr = (await response.text().catch(() => '')).slice(0, 400);
            if (!target.isAnthropic && response.status === 400) {
                const lower = lastHttpErr.toLowerCase();
                if (lower.includes('reasoning_effort') && !noReasoningEffortSet.has(capKey)) {
                    noReasoningEffortSet.add(capKey);
                    continue;
                }
                if (lower.includes('stream_options') && !noStreamOptionsSet.has(capKey)) {
                    noStreamOptionsSet.add(capKey);
                    continue;
                }
            }
            break;
        }
        if (!response || !response.ok) {
            yield {
                type: 'error',
                status: lastHttpStatus,
                text: `上游返回 HTTP ${lastHttpStatus}：${lastHttpErr || '空错误响应'}`,
            };
            return;
        }
        if (!response.body) {
            yield { type: 'error', text: '上游返回空响应流' };
            return;
        }
        const pendingEvents = [];
        const parsed = target.isAnthropic
            ? await consumeAnthropicSse(response.body, {
                onThink: (text) => pendingEvents.push({ type: 'think', text }),
                onDelta: !opts.tools || opts.tools.length === 0 ? (text) => pendingEvents.push({ type: 'delta', text }) : undefined,
            })
            : await consumeOpenAiSse(response.body, {
                onThink: (text) => pendingEvents.push({ type: 'think', text }),
                // 仅当无回想工具时实时透出 delta，防止工具轮顺口说的话污染正文
                onDelta: !opts.tools || opts.tools.length === 0 ? (text) => pendingEvents.push({ type: 'delta', text }) : undefined,
            });
        for (const ev of pendingEvents)
            yield ev;
        totalUsage.prompt_tokens += parsed.usage.prompt_tokens;
        totalUsage.completion_tokens += parsed.usage.completion_tokens;
        if (typeof parsed.usage.cache_read_tokens === 'number') {
            totalUsage.cache_read_tokens = (totalUsage.cache_read_tokens ?? 0) + parsed.usage.cache_read_tokens;
        }
        if (typeof parsed.usage.reasoning_tokens === 'number') {
            totalUsage.reasoning_tokens = (totalUsage.reasoning_tokens ?? 0) + parsed.usage.reasoning_tokens;
        }
        if (parsed.streamError) {
            yield { type: 'error', text: `流内错误：${parsed.streamError}` };
            return;
        }
        lastFinishReason = parsed.finishReason;
        finalContent = parsed.content;
        finalToolCalls = parsed.toolCalls;
        // 1. 若命中交活工具（如 turn_body），立即收工退出工具循环！
        if (opts.deliverToolName &&
            parsed.toolCalls.some((tc) => tc.function.name === opts.deliverToolName)) {
            break;
        }
        // 2. 没有工具调用或已达工具轮次上限，结束循环
        if (parsed.toolCalls.length === 0 || !opts.onToolCall || round >= maxRounds) {
            break;
        }
        // 3. 并发执行本轮回想/查询工具并回填 role=tool
        conversation.push({
            role: 'assistant',
            content: parsed.content || '',
            tool_calls: parsed.toolCalls,
        });
        let shouldStopAfter = false;
        const toolResults = await Promise.all(parsed.toolCalls.map(async (tc) => {
            const name = tc.function.name;
            if (stopOnSet.has(name))
                shouldStopAfter = true;
            let args = {};
            try {
                const parsedArgs = JSON.parse(tc.function.arguments || '{}');
                if (parsedArgs && typeof parsedArgs === 'object')
                    args = parsedArgs;
            }
            catch {
                args = { _raw: tc.function.arguments };
            }
            const label = opts.toolLabeler ? opts.toolLabeler(name, args) : name;
            const output = await Promise.resolve(opts.onToolCall(name, args)).catch((e) => `工具执行出错：${e}`);
            return { tc, name, label, args, output: String(output ?? '') };
        }));
        for (const r of toolResults) {
            yield { type: 'tool', name: r.name, label: r.label, args: r.args };
            conversation.push({
                role: 'tool',
                tool_call_id: r.tc.id || `call_${round}_${r.name}`,
                name: r.name,
                content: r.output || '（空）',
            });
        }
        if (shouldStopAfter)
            break;
    }
    const stopDiagnosis = diagnoseStopReason(lastFinishReason, false);
    yield {
        type: 'result',
        body: finalContent,
        rawContent: finalContent,
        toolCalls: finalToolCalls,
        finishReason: lastFinishReason,
        stopDiagnosis,
        truncated: Boolean(stopDiagnosis),
        usage: totalUsage,
        elapsedMs: Date.now() - t0,
        model: target.model,
        source: target.source,
    };
}
//# sourceMappingURL=run-agent.js.map