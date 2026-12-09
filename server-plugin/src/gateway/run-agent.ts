import { NarramemError } from '@narramem/shared';
import { consumeOpenAiSse, diagnoseStopReason } from './sse-parser.js';
import { resolveAgentTarget } from './st-bridge.js';
import type {
  AgentTarget,
  ChatMessage,
  GatewayEvent,
  RunAgentOptions,
  TokenUsage,
  ToolCall,
} from './types.js';

/** 进程级端点能力降级缓存：同一端点+模型首次碰壁即记住，不反复 400 */
const noReasoningEffortSet = new Set<string>();
const noStreamOptionsSet = new Set<string>();

function capabilityKey(target: AgentTarget): string {
  return `${target.baseUrl}::${target.model}`;
}

export function resetCapabilityCaches(): void {
  noReasoningEffortSet.clear();
  noStreamOptionsSet.clear();
}

function buildHeaders(target: AgentTarget): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (target.apiKey) {
    headers['Authorization'] = `Bearer ${target.apiKey}`;
  }
  return headers;
}

function normalizeBaseChatUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) return clean;
  return `${clean}/chat/completions`;
}

function buildOpenAiPayload(
  target: AgentTarget,
  messages: ChatMessage[],
  opts: RunAgentOptions,
): Record<string, unknown> {
  const key = capabilityKey(target);
  const payload: Record<string, unknown> = {
    model: target.model,
    messages: messages.map((m) => {
      const out: Record<string, unknown> = { role: m.role, content: m.content };
      if (m.tool_calls && m.tool_calls.length > 0) out.tool_calls = m.tool_calls;
      if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
      if (m.name) out.name = m.name;
      return out;
    }),
    stream: true,
  };

  if (!noStreamOptionsSet.has(key)) {
    payload.stream_options = { include_usage: true };
  }

  const s = opts.sampling || {};
  if (typeof s.temperature === 'number') payload.temperature = s.temperature;
  if (typeof s.top_p === 'number') payload.top_p = s.top_p;
  if (typeof s.max_tokens === 'number' && s.max_tokens > 0) payload.max_tokens = s.max_tokens;
  if (typeof s.frequency_penalty === 'number') payload.frequency_penalty = s.frequency_penalty;
  if (typeof s.presence_penalty === 'number') payload.presence_penalty = s.presence_penalty;
  if (typeof s.seed === 'number') payload.seed = s.seed;
  if (Array.isArray(s.stop) && s.stop.length > 0) payload.stop = s.stop;

  const effort = s.reasoning_effort || target.reasoningEffort;
  if (effort && effort !== 'auto' && !noReasoningEffortSet.has(key)) {
    payload.reasoning_effort = effort;
  }

  if (opts.tools && opts.tools.length > 0) {
    payload.tools = opts.tools;
  }

  return payload;
}

async function fetchModelsFromTarget(target: AgentTarget): Promise<Array<{ id: string; name: string }>> {
  const clean = target.baseUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  const url = `${clean}/models`;
  const res = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(target),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new NarramemError('CHANNEL_ERROR', `拉取模型失败（HTTP ${res.status}）：${txt.slice(0, 200)}`, 502);
  }
  const data = (await res.json()) as any;
  const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
  return rows
    .map((m: any) => {
      const id = typeof m === 'string' ? m : String(m?.id || '');
      return id ? { id, name: id } : null;
    })
    .filter((x: any): x is { id: string; name: string } => Boolean(x))
    .sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id));
}

export { fetchModelsFromTarget };

/**
 * 叙忆唯一 AI 调用总入口（13+1 槽位全走此口）：
 * - SSE 流式防 60s 静默 504；
 * - 能力自动探测降级（reasoning_effort / stream_options）；
 * - 支持多轮工具调用 + 并发执行 + `deliverToolName`（如 turn_body）命中立即收工；
 * - 精准输出断因诊断，绝不把渠道报错与模型拒写混为一谈。
 */
export async function* runAgent(opts: RunAgentOptions): AsyncGenerator<GatewayEvent> {
  const t0 = Date.now();
  const target: AgentTarget = opts.targetOverride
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
  const conversation: ChatMessage[] = opts.messages.map((m) => ({ ...m }));
  const totalUsage: TokenUsage = { prompt_tokens: 0, completion_tokens: 0 };
  const stopOnSet = new Set(opts.stopOnTools || []);

  let finalContent = '';
  let finalToolCalls: ToolCall[] = [];
  let lastFinishReason = '';

  for (let round = 0; round <= maxRounds; round++) {
    const allowTools = round < maxRounds ? opts.tools : opts.deliverToolName ? opts.tools?.filter((t) => t.function.name === opts.deliverToolName) : undefined;
    const roundOpts: RunAgentOptions = { ...opts, tools: allowTools };

    const capKey = capabilityKey(target);
    let response: Response | null = null;
    let lastHttpErr = '';
    let lastHttpStatus = 0;

    // 最多 2 次能力自适配重试（仅针对 400 reasoning_effort / stream_options）
    for (let compatTry = 0; compatTry < 3; compatTry++) {
      const payload = buildOpenAiPayload(target, conversation, roundOpts);
      const url = normalizeBaseChatUrl(target.baseUrl);
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: buildHeaders(target),
          body: JSON.stringify(payload),
          signal: opts.signal,
        });
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          yield { type: 'error', text: '请求已中止' };
          return;
        }
        yield { type: 'error', text: `连接上游失败（${target.source}）：${err?.message || String(err)}` };
        return;
      }

      if (response.ok) break;
      lastHttpStatus = response.status;
      lastHttpErr = (await response.text().catch(() => '')).slice(0, 400);

      if (response.status === 400) {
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

    const pendingEvents: GatewayEvent[] = [];
    const parsed = await consumeOpenAiSse(response.body, {
      onThink: (text) => pendingEvents.push({ type: 'think', text }),
      // 仅当无回想工具时实时透出 delta，防止工具轮顺口说的话污染正文
      onDelta: !opts.tools || opts.tools.length === 0 ? (text) => pendingEvents.push({ type: 'delta', text }) : undefined,
    });

    for (const ev of pendingEvents) yield ev;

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
    if (
      opts.deliverToolName &&
      parsed.toolCalls.some((tc) => tc.function.name === opts.deliverToolName)
    ) {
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
    const toolResults = await Promise.all(
      parsed.toolCalls.map(async (tc) => {
        const name = tc.function.name;
        if (stopOnSet.has(name)) shouldStopAfter = true;
        let args: Record<string, unknown> = {};
        try {
          const parsedArgs = JSON.parse(tc.function.arguments || '{}');
          if (parsedArgs && typeof parsedArgs === 'object') args = parsedArgs;
        } catch {
          args = { _raw: tc.function.arguments };
        }
        const label = opts.toolLabeler ? opts.toolLabeler(name, args) : name;
        const output = await Promise.resolve(opts.onToolCall!(name, args)).catch((e) => `工具执行出错：${e}`);
        return { tc, name, label, args, output: String(output ?? '') };
      }),
    );

    for (const r of toolResults) {
      yield { type: 'tool', name: r.name, label: r.label, args: r.args };
      conversation.push({
        role: 'tool',
        tool_call_id: r.tc.id || `call_${round}_${r.name}`,
        name: r.name,
        content: r.output || '（空）',
      });
    }

    if (shouldStopAfter) break;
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
