import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mapWithConcurrency } from '@narramem/shared';
import { buildAnthropicPayload, resetCapabilityCaches, runAgent } from './run-agent.js';
import { mergeToolCallDelta } from './sse-parser.js';
import { countTextTokens, listStConnectionProfiles, resetEndpointKeyCursors, resolveAgentTarget, resolveAllSlotSummaries, writeStSecretValue, } from './st-bridge.js';
let server;
let baseUrl = '';
let requestCount = 0;
let lastPayloads = [];
beforeAll(async () => {
    server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
            requestCount++;
            const body = raw ? JSON.parse(raw) : {};
            lastPayloads.push(body);
            // 场景 0：原生 Anthropic /v1/messages SSE 流式返回
            if (req.url && req.url.endsWith('/messages')) {
                res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
                res.write('event: message_start\ndata: ' + JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 33 } } }) + '\n\n');
                res.write('event: content_block_delta\ndata: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '原生思考' } }) + '\n\n');
                res.write('event: content_block_delta\ndata: ' + JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '月色落进庭院。' } }) + '\n\n');
                res.write('event: message_delta\ndata: ' + JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } }) + '\n\n');
                res.end();
                return;
            }
            // 场景 1：模拟不支持 reasoning_effort 的端点首轮返回 400
            if (body.model === 'no-effort-model' && body.reasoning_effort) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: { message: 'Unknown parameter: reasoning_effort' } }));
                return;
            }
            // 场景 2：模拟两轮工具调用（第 1 轮调 recall，第 2 轮调 turn_body 当场收工）
            if (body.model === 'tool-loop-model') {
                const hasToolMsg = body.messages.some((m) => m.role === 'tool');
                res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
                if (!hasToolMsg) {
                    res.write('data: ' +
                        JSON.stringify({
                            choices: [{ delta: { reasoning_content: '先查记忆。' }, finish_reason: null }],
                        }) +
                        '\n\n');
                    res.write('data: ' +
                        JSON.stringify({
                            choices: [
                                {
                                    delta: {
                                        tool_calls: [
                                            { index: 0, id: 'call_1', type: 'function', function: { name: 'recall', arguments: '{"name":"林' } },
                                        ],
                                    },
                                },
                            ],
                        }) +
                        '\n\n');
                    res.write('data: ' +
                        JSON.stringify({
                            choices: [
                                {
                                    delta: { tool_calls: [{ index: 0, function: { arguments: '晚","turn":3}' } }] },
                                    finish_reason: 'tool_calls',
                                },
                            ],
                        }) +
                        '\n\n');
                    res.write('data: [DONE]\n\n');
                    res.end();
                    return;
                }
                // 第 2 轮直接调交活工具 turn_body
                res.write('data: ' +
                    JSON.stringify({
                        choices: [
                            {
                                delta: {
                                    tool_calls: [
                                        {
                                            index: 0,
                                            id: 'call_2',
                                            type: 'function',
                                            function: { name: 'turn_body', arguments: JSON.stringify({ content: '林晚轻笑一声。' }) },
                                        },
                                    ],
                                },
                                finish_reason: 'tool_calls',
                            },
                        ],
                        usage: { prompt_tokens: 120, completion_tokens: 45 },
                    }) +
                    '\n\n');
                res.write('data: [DONE]\n\n');
                res.end();
                return;
            }
            // 场景 3：正常流式中文输出（故意拆成多 chunk）
            res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
            res.write('data: ' + JSON.stringify({ choices: [{ delta: { reasoning: '构思' } }] }) + '\n\n');
            res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '窗外下起' } }] }) + '\n\n');
            res.write('data: ' +
                JSON.stringify({
                    choices: [{ delta: { content: '细雨。' }, finish_reason: 'stop' }],
                    usage: { prompt_tokens: 50, completion_tokens: 12 },
                }) +
                '\n\n');
            res.write('data: [DONE]\n\n');
            res.end();
        });
    });
    await new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            baseUrl = `http://127.0.0.1:${addr.port}/v1`;
            resolve();
        });
    });
});
afterAll(async () => {
    await new Promise((resolve) => server.close(() => resolve()));
});
afterEach(() => {
    requestCount = 0;
    lastPayloads = [];
    resetCapabilityCaches();
});
describe('M02 Native Channel Gateway & Tokenizer Bridge', () => {
    it('streams Chinese text, separates reasoning, and auto-degrades unsupported reasoning_effort', async () => {
        const events = [];
        for await (const ev of runAgent({
            agentId: 'writer',
            targetOverride: {
                source: 'custom',
                baseUrl,
                apiKey: '',
                model: 'no-effort-model',
                reasoningEffort: 'low',
                isAnthropic: false,
                isLocal: true,
            },
            messages: [{ role: 'user', content: '测试' }],
        })) {
            events.push(ev);
        }
        expect(requestCount).toBe(2); // 第 1 次 400，第 2 次自动去掉 reasoning_effort 成功
        expect(events.some((e) => e.type === 'think' && e.text === '构思')).toBe(true);
        const result = events.find((e) => e.type === 'result');
        expect(result && result.type === 'result' ? result.body : '').toBe('窗外下起细雨。');
    });
    it('executes multi-round tool calls and stops immediately when deliverToolName (turn_body) is invoked', async () => {
        const events = [];
        const called = [];
        for await (const ev of runAgent({
            agentId: 'writer',
            targetOverride: {
                source: 'custom',
                baseUrl,
                apiKey: '',
                model: 'tool-loop-model',
                isAnthropic: false,
                isLocal: true,
            },
            messages: [{ role: 'user', content: '继续' }],
            tools: [
                { type: 'function', function: { name: 'recall', description: 'recall', parameters: { type: 'object' } } },
                { type: 'function', function: { name: 'turn_body', description: 'body', parameters: { type: 'object' } } },
            ],
            deliverToolName: 'turn_body',
            onToolCall: async (name, args) => {
                called.push({ name, args });
                return '记忆内容：T003 她递来一把伞。';
            },
            toolLabeler: (name, args) => (name === 'recall' ? `回想起 ${args.name} · T00${args.turn}` : name),
        })) {
            events.push(ev);
        }
        expect(requestCount).toBe(2);
        expect(called).toEqual([{ name: 'recall', args: { name: '林晚', turn: 3 } }]);
        expect(events.some((e) => e.type === 'tool' && e.label === '回想起 林晚 · T003')).toBe(true);
        const result = events.find((e) => e.type === 'result');
        expect(result && result.type === 'result' ? result.toolCalls[0]?.function.name : '').toBe('turn_body');
    });
    it('resolves ST Connection Profiles, reads/writes secrets without leaking plaintext, and counts tokens', async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'narramem-st-user-'));
        try {
            const saved = await writeStSecretValue({ root: tmpDir }, 'custom', 'demo-key-123456', 'TestKey', tmpDir);
            expect(saved.masked).toBe('demo***3456');
            await fs.writeFile(path.join(tmpDir, 'settings.json'), JSON.stringify({
                oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:9999/v1', custom_model: 'm1' },
                extension_settings: {
                    connectionManager: {
                        profiles: [
                            {
                                id: 'prof-gemini',
                                name: 'Gemini 测试',
                                mode: 'cc',
                                api: 'custom',
                                model: 'gemini-2.5-pro',
                                'api-url': 'http://127.0.0.1:8888/v1',
                                'secret-id': saved.id,
                            },
                        ],
                    },
                },
            }));
            const profiles = await listStConnectionProfiles({ root: tmpDir });
            expect(profiles).toHaveLength(1);
            expect(profiles[0]?.name).toBe('Gemini 测试');
            const narramemRoot = path.join(tmpDir, 'narramem');
            await fs.mkdir(narramemRoot, { recursive: true });
            await fs.writeFile(path.join(narramemRoot, 'engines.json'), JSON.stringify({
                slots: { state: { mode: 'st-profile', profileId: 'prof-gemini' } },
                endpoints: [],
            }));
            // `design` 属于 FOLLOW_STATE_AGENTS，未单独配时自动继承 `state` 的 ST Profile！
            const target = await resolveAgentTarget('design', { root: tmpDir }, narramemRoot, tmpDir);
            expect(target.model).toBe('gemini-2.5-pro');
            expect(target.apiKey).toBe('demo-key-123456');
            expect(target.profileId).toBe('prof-gemini');
            const tok = await countTextTokens('林晚推开窗，微风吹动发梢。', 'gpt-4o', tmpDir);
            expect(tok.count).toBeGreaterThan(5);
        }
        finally {
            await fs.rm(tmpDir, { recursive: true, force: true });
        }
    });
    it('keeps parallel SSE tool_calls cleanly separated even when proxy reuses index=0 across distinct call ids', () => {
        const acc = [];
        mergeToolCallDelta(acc, {
            index: 0,
            id: 'call_a',
            type: 'function',
            function: { name: 'read_guide', arguments: '{"name":"写卡必读"}' },
            extra_content: { google: { thought_signature: 'sig_abc_123' } },
        });
        mergeToolCallDelta(acc, {
            index: 0,
            id: 'call_b',
            type: 'function',
            function: { name: 'read_guide', arguments: '{"name":"变量与界面"}' },
        });
        mergeToolCallDelta(acc, {
            index: 0,
            id: 'call_c',
            type: 'function',
            function: { name: 'create_card', arguments: '{"cardName":"松风阁"}' },
        });
        expect(acc).toHaveLength(3);
        expect(acc.map((x) => x.function.name)).toEqual(['read_guide', 'read_guide', 'create_card']);
        expect(acc.map((x) => x.id)).toEqual(['call_a', 'call_b', 'call_c']);
        expect(acc[0].extra_content?.google?.thought_signature).toBe('sig_abc_123');
    });
    it('routes writer / state / illus independently, rotates multiple keys per endpoint, and enforces concurrency limit', async () => {
        resetEndpointKeyCursors();
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'narramem-multi-ep-'));
        try {
            const saved = await writeStSecretValue({ root: tmpDir }, 'custom', 'st-premium-key-9999', 'Premium', tmpDir);
            await fs.writeFile(path.join(tmpDir, 'settings.json'), JSON.stringify({
                oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:9001/v1', custom_model: 'default-m' },
                extension_settings: {
                    connectionManager: {
                        profiles: [
                            {
                                id: 'prof-opus',
                                name: '正文高配',
                                mode: 'cc',
                                api: 'custom',
                                model: 'claude-opus-4-6',
                                'api-url': 'http://127.0.0.1:9002/v1',
                                'secret-id': saved.id,
                            },
                        ],
                    },
                },
            }));
            const narramemRoot = path.join(tmpDir, 'narramem');
            await fs.mkdir(narramemRoot, { recursive: true });
            await fs.writeFile(path.join(narramemRoot, 'engines.json'), JSON.stringify({
                endpoints: [
                    {
                        name: '后台便宜站',
                        baseUrl: 'http://127.0.0.1:9003/v1',
                        apiKey: 'bg-key-A',
                        apiKeys: ['bg-key-A', 'bg-key-B', 'bg-key-C'],
                        defaultModel: 'deepseek-chat',
                    },
                    {
                        name: '画图导演站',
                        baseUrl: 'http://127.0.0.1:9004/v1',
                        apiKey: 'illus-key-1',
                        defaultModel: 'gemini-2.5-flash',
                    },
                ],
                slots: {
                    writer: { mode: 'st-profile', profileId: 'prof-opus' },
                    state: { mode: 'custom-endpoint', endpointName: '后台便宜站', model: 'deepseek-chat' },
                    illus: { mode: 'custom-endpoint', endpointName: '画图导演站', model: 'gemini-2.5-flash' },
                },
                concurrency: { scribe: 2 },
            }));
            // 1. 正文走 ST Profile、叙忆走后台便宜站、插画导演走画图导演站、设计师未单配自动跟随叙忆
            const wTarget = await resolveAgentTarget('writer', { root: tmpDir }, narramemRoot, tmpDir);
            const s1 = await resolveAgentTarget('state', { root: tmpDir }, narramemRoot, tmpDir);
            const s2 = await resolveAgentTarget('state', { root: tmpDir }, narramemRoot, tmpDir);
            const s3 = await resolveAgentTarget('design', { root: tmpDir }, narramemRoot, tmpDir);
            const iTarget = await resolveAgentTarget('illus', { root: tmpDir }, narramemRoot, tmpDir);
            expect(wTarget.model).toBe('claude-opus-4-6');
            expect(wTarget.apiKey).toBe('st-premium-key-9999');
            expect(iTarget.model).toBe('gemini-2.5-flash');
            expect(iTarget.apiKey).toBe('illus-key-1');
            // 3 次并发调用「后台便宜站」应严格轮询使用 3 把不同 Key
            expect([s1.apiKey, s2.apiKey, s3.apiKey]).toEqual(['bg-key-A', 'bg-key-B', 'bg-key-C']);
            const summaries = await resolveAllSlotSummaries({ root: tmpDir }, narramemRoot, tmpDir);
            expect(summaries.writer.sourceLabel).toBe('酒馆配置：正文高配');
            expect(summaries.state.sourceLabel).toBe('自定义：后台便宜站');
            expect(summaries.design.inheritedFrom).toBe('state');
            expect(summaries.illus.isExplicit).toBe(true);
            // 2. mapWithConcurrency 严格限制最大并发数且保持顺序
            let running = 0;
            let peak = 0;
            const out = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (n) => {
                running++;
                peak = Math.max(peak, running);
                await new Promise((r) => setTimeout(r, 15));
                running--;
                return n * 10;
            });
            expect(peak).toBeLessThanOrEqual(2);
            expect(out).toEqual([10, 20, 30, 40, 50]);
        }
        finally {
            await fs.rm(tmpDir, { recursive: true, force: true });
        }
    });
    it('supports native Anthropic /v1/messages payload conversion and streaming SSE', async () => {
        const payload = buildAnthropicPayload({
            agentId: 'writer',
            source: 'claude',
            baseUrl,
            apiKey: 'demo-ant-key',
            model: 'claude-sonnet-4-6',
            isAnthropic: true,
            isLocal: true,
        }, [
            { role: 'system', content: '系统规则' },
            { role: 'user', content: '第一句' },
            { role: 'user', content: '第二句' },
        ], { agentId: 'writer', messages: [] });
        expect(Array.isArray(payload.system)).toBe(true);
        expect(payload.messages).toHaveLength(1); // 相邻 user 自动合并
        const events = [];
        for await (const ev of runAgent({
            agentId: 'writer',
            targetOverride: {
                source: 'claude',
                baseUrl,
                apiKey: 'demo-ant-key',
                model: 'claude-sonnet-4-6',
                isAnthropic: true,
                isLocal: true,
            },
            messages: [{ role: 'user', content: '测试原生 Claude' }],
        })) {
            events.push(ev);
        }
        expect(events.some((e) => e.type === 'think' && e.text === '原生思考')).toBe(true);
        const result = events.find((e) => e.type === 'result');
        expect(result && result.type === 'result' ? result.body : '').toBe('月色落进庭院。');
    });
});
//# sourceMappingURL=gateway.test.js.map