import { AGENT_IDS, FOLLOW_STATE_AGENTS, NarramemError } from '@narramem/shared';
import { getUserNarramemRoot } from '../kernel/paths.js';
import { countMessagesTokens, countTextTokens, getEndpointKeys, listStConnectionProfiles, listStReverseProxies, maskSecret, maskSecretTail, readEngineConfig, readStCurrentSummary, resolveAgentTarget, resolveAllSlotSummaries, resolveExplicitTarget, writeEngineConfig, writeStSecretValue, } from './st-bridge.js';
import { fetchModelsFromTarget, testTargetConnection } from './run-agent.js';
const AGENT_ID_SET = new Set(AGENT_IDS);
function sanitizeSlotBinding(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const mode = raw.mode === 'st-profile' || raw.mode === 'custom-endpoint' ? raw.mode : 'st-current';
    const out = { mode };
    if (mode === 'st-profile' && typeof raw.profileId === 'string' && raw.profileId.trim()) {
        out.profileId = raw.profileId.trim();
    }
    if (mode === 'custom-endpoint' && typeof raw.endpointName === 'string' && raw.endpointName.trim()) {
        out.endpointName = raw.endpointName.trim();
    }
    if (typeof raw.model === 'string' && raw.model.trim()) {
        out.model = raw.model.trim();
    }
    if (typeof raw.reasoningEffort === 'string' && raw.reasoningEffort.trim()) {
        out.reasoningEffort = raw.reasoningEffort.trim();
    }
    return out;
}
async function buildEnginesPayload(stReq, userRoot, stRoot) {
    const [profiles, proxies, stCurrent, cfg, resolvedSlots] = await Promise.all([
        listStConnectionProfiles(stReq.user?.directories),
        listStReverseProxies(stReq.user?.directories),
        readStCurrentSummary(stReq.user?.directories, stRoot),
        readEngineConfig(userRoot),
        resolveAllSlotSummaries(stReq.user?.directories, userRoot, stRoot),
    ]);
    return {
        ok: true,
        agentIds: AGENT_IDS,
        followStateAgents: [...FOLLOW_STATE_AGENTS],
        stCurrent,
        stProfiles: profiles,
        stProxies: proxies,
        slots: cfg.slots,
        resolvedSlots,
        concurrency: cfg.concurrency || { scribe: 4 },
        endpoints: cfg.endpoints.map((ep) => {
            const keys = getEndpointKeys(ep);
            return {
                name: ep.name,
                baseUrl: ep.baseUrl,
                defaultModel: ep.defaultModel || '',
                hasKey: keys.length > 0,
                keyCount: keys.length,
                maskedKey: keys[0] ? maskSecret(keys[0]) : '',
                keyTails: keys.map((k) => maskSecretTail(k)),
            };
        }),
    };
}
export function registerGatewayRoutes(router, opts = {}) {
    const stRoot = opts.stRoot || process.cwd();
    // 1. 列出 ST 当前连接 + ST Connection Profiles + 14 槽位实时解析状态 + 多出处多 Key 脱敏摘要 + 并发配置
    router.get('/gateway/engines', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            res.json(await buildEnginesPayload(stReq, userRoot, stRoot));
        }
        catch (err) {
            res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: err?.message || String(err) });
        }
    });
    // 2. 全量保存（保持向后兼容旧客户端调用）
    router.post('/gateway/engines', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const oldCfg = await readEngineConfig(userRoot);
            const body = req.body || {};
            const nextSlots = body.slots && typeof body.slots === 'object' ? body.slots : oldCfg.slots;
            let nextEndpoints = oldCfg.endpoints;
            if (Array.isArray(body.endpoints)) {
                const oldMap = new Map(oldCfg.endpoints.map((e) => [e.name, e]));
                nextEndpoints = body.endpoints
                    .filter((e) => e && typeof e.name === 'string' && typeof e.baseUrl === 'string')
                    .map((e) => {
                    const name = e.name.trim();
                    const prev = oldMap.get(name);
                    const prevKeys = prev ? getEndpointKeys(prev) : [];
                    let nextKeys;
                    if (Array.isArray(e.apiKeys)) {
                        nextKeys = e.apiKeys.map((k) => String(k || '').trim()).filter(Boolean);
                    }
                    else if (typeof e.apiKey === 'string' && e.apiKey.trim()) {
                        nextKeys = [e.apiKey.trim(), ...prevKeys.filter((k) => k !== e.apiKey.trim())];
                    }
                    else {
                        nextKeys = prevKeys;
                    }
                    return {
                        name,
                        baseUrl: e.baseUrl.trim(),
                        apiKey: nextKeys[0] || '',
                        apiKeys: nextKeys,
                        defaultModel: typeof e.defaultModel === 'string' ? e.defaultModel.trim() : prev?.defaultModel || '',
                    };
                });
            }
            const nextConcurrency = body.concurrency && typeof body.concurrency === 'object'
                ? {
                    scribe: Math.max(1, Math.min(8, Math.floor(Number(body.concurrency.scribe || oldCfg.concurrency?.scribe || 4)))),
                }
                : oldCfg.concurrency;
            await writeEngineConfig(userRoot, { slots: nextSlots, endpoints: nextEndpoints, concurrency: nextConcurrency });
            res.json(await buildEnginesPayload(stReq, userRoot, stRoot));
        }
        catch (err) {
            res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: err?.message || String(err) });
        }
    });
    // 2a. 单独配置或清空某一个槽位（clear=true 即恢复跟随叙忆/跟随正文/酒馆当前）
    router.post('/gateway/engines/slot', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const agentId = String(req.body?.agentId || '').trim();
            if (!AGENT_ID_SET.has(agentId)) {
                throw new NarramemError('INVALID_INPUT', `未知槽位：${agentId}`, 400);
            }
            const cfg = await readEngineConfig(userRoot);
            if (req.body?.clear) {
                delete cfg.slots[agentId];
            }
            else {
                const binding = sanitizeSlotBinding(req.body?.binding ?? req.body);
                if (!binding)
                    throw new NarramemError('INVALID_INPUT', '无效的槽位配置', 400);
                cfg.slots[agentId] = binding;
            }
            await writeEngineConfig(userRoot, cfg);
            res.json(await buildEnginesPayload(stReq, userRoot, stRoot));
        }
        catch (err) {
            const status = err instanceof NarramemError ? err.status : 500;
            res.status(status).json({ ok: false, code: err?.code || 'INTERNAL_ERROR', message: err?.message || String(err) });
        }
    });
    // 2b. 一键批量套用同一出处与模型到多个槽位（例如全部后台槽位一键换便宜快 API）
    router.post('/gateway/engines/batch', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const agentIds = Array.isArray(req.body?.agentIds) ? req.body.agentIds : [];
            if (agentIds.length === 0) {
                throw new NarramemError('INVALID_INPUT', '请选择要批量套用的槽位', 400);
            }
            const cfg = await readEngineConfig(userRoot);
            const clear = Boolean(req.body?.clear);
            const binding = clear ? null : sanitizeSlotBinding(req.body?.binding);
            if (!clear && !binding) {
                throw new NarramemError('INVALID_INPUT', '请提供有效的渠道与模型配置', 400);
            }
            for (const rawId of agentIds) {
                if (!AGENT_ID_SET.has(rawId))
                    continue;
                const id = rawId;
                if (clear)
                    delete cfg.slots[id];
                else
                    cfg.slots[id] = { ...binding };
            }
            await writeEngineConfig(userRoot, cfg);
            res.json(await buildEnginesPayload(stReq, userRoot, stRoot));
        }
        catch (err) {
            const status = err instanceof NarramemError ? err.status : 500;
            res.status(status).json({ ok: false, code: err?.code || 'INTERNAL_ERROR', message: err?.message || String(err) });
        }
    });
    // 2c. 新增/编辑自定义出处、增删多把轮询密钥、改名（自动级联更新指向该出处的槽位）
    router.post('/gateway/engines/endpoint', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const cfg = await readEngineConfig(userRoot);
            const body = req.body || {};
            const name = String(body.name || '').trim();
            if (!name)
                throw new NarramemError('INVALID_INPUT', '请填写接口出处名称', 400);
            const idx = cfg.endpoints.findIndex((e) => e.name === name);
            if (idx < 0) {
                const baseUrl = String(body.baseUrl || '').trim();
                if (!baseUrl)
                    throw new NarramemError('INVALID_INPUT', '请填写接口地址（Base URL）', 400);
                const initKeys = [];
                if (typeof body.apiKey === 'string' && body.apiKey.trim())
                    initKeys.push(body.apiKey.trim());
                if (Array.isArray(body.apiKeys)) {
                    for (const k of body.apiKeys) {
                        const clean = String(k || '').trim();
                        if (clean && !initKeys.includes(clean))
                            initKeys.push(clean);
                    }
                }
                cfg.endpoints.push({
                    name,
                    baseUrl,
                    apiKey: initKeys[0] || '',
                    apiKeys: initKeys,
                    defaultModel: String(body.defaultModel || '').trim(),
                });
            }
            else {
                const cur = cfg.endpoints[idx];
                let keys = getEndpointKeys(cur);
                if (typeof body.addKey === 'string' && body.addKey.trim()) {
                    const nk = body.addKey.trim();
                    if (!keys.includes(nk))
                        keys.push(nk);
                }
                if (typeof body.removeKeyIndex === 'number' && body.removeKeyIndex >= 0 && body.removeKeyIndex < keys.length) {
                    keys.splice(body.removeKeyIndex, 1);
                }
                if (typeof body.apiKey === 'string' && body.apiKey.trim() && !body.addKey) {
                    const nk = body.apiKey.trim();
                    keys = [nk, ...keys.filter((k) => k !== nk)];
                }
                const nextName = typeof body.renameTo === 'string' && body.renameTo.trim() ? body.renameTo.trim() : cur.name;
                if (nextName !== cur.name) {
                    if (cfg.endpoints.some((e) => e.name === nextName)) {
                        throw new NarramemError('CONFLICT', `已存在同名出处「${nextName}」`, 409);
                    }
                    // 级联更新指向旧出处名的所有槽位
                    for (const k of Object.keys(cfg.slots)) {
                        const s = cfg.slots[k];
                        if (s?.mode === 'custom-endpoint' && s.endpointName === cur.name) {
                            s.endpointName = nextName;
                        }
                    }
                }
                cfg.endpoints[idx] = {
                    name: nextName,
                    baseUrl: typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : cur.baseUrl,
                    apiKey: keys[0] || '',
                    apiKeys: keys,
                    defaultModel: typeof body.defaultModel === 'string' ? body.defaultModel.trim() : cur.defaultModel || '',
                };
            }
            await writeEngineConfig(userRoot, cfg);
            res.json(await buildEnginesPayload(stReq, userRoot, stRoot));
        }
        catch (err) {
            const status = err instanceof NarramemError ? err.status : 500;
            res.status(status).json({ ok: false, code: err?.code || 'INTERNAL_ERROR', message: err?.message || String(err) });
        }
    });
    // 2d. 删除自定义出处并清理悬空槽位引用
    router.delete('/gateway/engines/endpoint/:name', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const targetName = decodeURIComponent(String(req.params.name || '')).trim();
            const cfg = await readEngineConfig(userRoot);
            cfg.endpoints = cfg.endpoints.filter((e) => e.name !== targetName);
            for (const k of Object.keys(cfg.slots)) {
                const s = cfg.slots[k];
                if (s?.mode === 'custom-endpoint' && s.endpointName === targetName) {
                    delete cfg.slots[k];
                }
            }
            await writeEngineConfig(userRoot, cfg);
            res.json(await buildEnginesPayload(stReq, userRoot, stRoot));
        }
        catch (err) {
            res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: err?.message || String(err) });
        }
    });
    // 2e. 调整后台并发上限（1 ~ 8，默认 4）
    router.post('/gateway/engines/concurrency', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const cfg = await readEngineConfig(userRoot);
            const scribe = Math.max(1, Math.min(8, Math.floor(Number(req.body?.scribe || 4))));
            cfg.concurrency = { ...(cfg.concurrency || {}), scribe };
            await writeEngineConfig(userRoot, cfg);
            res.json(await buildEnginesPayload(stReq, userRoot, stRoot));
        }
        catch (err) {
            res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: err?.message || String(err) });
        }
    });
    // 3. 在叙忆前端直接向 ST 原生 secrets.json 写入 API Key（双向互通，零返回明文）
    router.post('/gateway/st-secret', async (req, res) => {
        try {
            const stReq = req;
            if (!stReq.user?.directories) {
                throw new NarramemError('INVALID_INPUT', '未检测到 SillyTavern 用户目录上下文', 400);
            }
            const { source, apiKey, label } = req.body || {};
            if (!source || !apiKey) {
                throw new NarramemError('INVALID_INPUT', '请提供渠道类型 source 与 apiKey', 400);
            }
            const saved = await writeStSecretValue(stReq.user.directories, String(source), String(apiKey), String(label || 'Narramem'), stRoot);
            res.json({ ok: true, secret: saved });
        }
        catch (err) {
            const status = err instanceof NarramemError ? err.status : 500;
            res.status(status).json({ ok: false, code: err?.code || 'INTERNAL_ERROR', message: err?.message || String(err) });
        }
    });
    // 4. 测试任意渠道连通性并返回耗时与模型数（支持 st-current / st-profile / custom-endpoint / raw）
    router.post('/gateway/test-target', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const body = req.body || {};
            const mode = body.mode === 'st-profile' || body.mode === 'custom-endpoint' || body.mode === 'raw'
                ? body.mode
                : 'st-current';
            const target = await resolveExplicitTarget({
                mode,
                profileId: body.profileId ? String(body.profileId) : undefined,
                endpointName: body.endpointName ? String(body.endpointName) : undefined,
                baseUrl: body.baseUrl ? String(body.baseUrl) : undefined,
                apiKey: body.apiKey ? String(body.apiKey) : undefined,
            }, stReq.user?.directories, userRoot, stRoot);
            const result = await testTargetConnection(target);
            res.json(result);
        }
        catch (err) {
            res.status(500).json({ ok: false, ms: 0, count: 0, models: [], error: err?.message || String(err) });
        }
    });
    // 5. 拉取模型列表（支持直接传 mode+profileId/endpointName，也兼容传 agentId）
    router.post('/gateway/models', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const body = req.body || {};
            const target = body.mode
                ? await resolveExplicitTarget({
                    mode: body.mode,
                    profileId: body.profileId ? String(body.profileId) : undefined,
                    endpointName: body.endpointName ? String(body.endpointName) : undefined,
                    baseUrl: body.baseUrl ? String(body.baseUrl) : undefined,
                    apiKey: body.apiKey ? String(body.apiKey) : undefined,
                }, stReq.user?.directories, userRoot, stRoot)
                : await resolveAgentTarget((body.agentId || 'writer'), stReq.user?.directories, userRoot, stRoot);
            if (!target.baseUrl) {
                throw new NarramemError('INVALID_INPUT', '当前渠道未配置 Base URL', 400);
            }
            const models = await fetchModelsFromTarget(target);
            res.json({ ok: true, models });
        }
        catch (err) {
            const status = err instanceof NarramemError ? err.status : 502;
            res.status(status).json({ ok: false, code: err?.code || 'CHANNEL_ERROR', message: err?.message || String(err) });
        }
    });
    // 6. 原生分词器桥接口
    router.post('/gateway/tokenize', async (req, res) => {
        try {
            const { text, messages, model } = req.body || {};
            const result = Array.isArray(messages)
                ? await countMessagesTokens(messages, model || 'gpt-4o', stRoot)
                : await countTextTokens(String(text || ''), model || 'gpt-4o', stRoot);
            res.json({ ok: true, ...result });
        }
        catch (err) {
            res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: err?.message || String(err) });
        }
    });
}
//# sourceMappingURL=gateway-routes.js.map