import fs from 'node:fs/promises';
import path from 'node:path';
import { KeyedMutex } from '@narramem/shared';
import { applyUiVarOps, normalizeVars, parseVarDecl, stripDerivedForSave } from '@narramem/vars-core';
import { buildAlwaysWorldPrefix } from '@narramem/world-core';
import { runAgent } from '../gateway/run-agent.js';
import { getUserHandle, getUserNarramemRoot, sanitizeSegment } from '../kernel/paths.js';
import { ensureDir, exists, readJsonSafe, readTextSafe, writeAtomic, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { readSceneMeta } from '../runtime/scribe-lander.js';
import { listTurnNumbers, padTurn, turnBodyPath } from '../runtime/snapshot-manager.js';
import { readSaveConfig, scanWorldCardFiles } from '../world/world-service.js';
import { buildCardDocument, guessMime, resolveSafeWorldSubpath } from './card-doc-builder.js';
export const CARD_STORE_FILE = '卡存.json';
export const CARD_STORE_MAX_BYTES = 8 * 1024 * 1024;
export const FAV_FILE = '收藏.json';
const cardStoreMutex = new KeyedMutex();
/**
 * 1:1 移植分格防互盖 `卡存.json`：格式为 `{"块": {"面板A": {...}, "面板B": {...}}}`。
 * 每块面板只读写自己那一格，并由 KeyedMutex 串行保护，彻底消除多面板并发覆盖丢数据。
 */
export async function readPanelStoreSlot(saveDir, panelName) {
    const raw = await readJsonSafe(path.join(saveDir, CARD_STORE_FILE), {});
    const slots = raw && typeof raw['块'] === 'object' && raw['块'] !== null ? raw['块'] : {};
    const mine = slots[panelName];
    return mine && typeof mine === 'object' ? mine : {};
}
export async function writePanelStoreSlot(saveDir, panelName, data) {
    return cardStoreMutex.runExclusive(saveDir, async () => {
        const storePath = path.join(saveDir, CARD_STORE_FILE);
        const raw = await readJsonSafe(storePath, {});
        const slots = raw && typeof raw['块'] === 'object' && raw['块'] !== null ? { ...raw['块'] } : {};
        slots[panelName] = data && typeof data === 'object' ? data : {};
        const next = { 块: slots };
        const serialized = JSON.stringify(next);
        if (Buffer.byteLength(serialized, 'utf8') > CARD_STORE_MAX_BYTES) {
            throw new Error('卡存.json 超出 8MB 上限');
        }
        await writeJsonAtomic(storePath, next);
        return slots[panelName];
    });
}
async function loadWorldSchema(worldDir) {
    const cards = await scanWorldCardFiles(worldDir);
    const varCard = cards.find((c) => c.type === '变量');
    if (!varCard)
        return null;
    const raw = await readTextSafe(path.join(worldDir, varCard.relPath));
    return parseVarDecl(raw);
}
export function registerCardRoutes(router, opts = {}) {
    function resolveSave(req) {
        const stReq = req;
        const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
        const userHandle = getUserHandle(stReq);
        const saveId = sanitizeSegment(String(req.params.saveId || ''), 60);
        const saveDir = path.join(userRoot, 'saves', saveId);
        return { stReq, userRoot, userHandle, saveId, saveDir };
    }
    // 1. 列出该存档世界书声明的所有面板元数据
    router.get('/saves/:saveId/card-faces', async (req, res) => {
        try {
            const { userRoot, saveDir } = resolveSave(req);
            const cfg = await readSaveConfig(saveDir);
            const worldDir = path.join(userRoot, 'worlds', cfg.worldBook);
            const schema = await loadWorldSchema(worldDir);
            const panels = (schema?.panels || []).map((p, idx) => ({
                index: idx,
                name: p.name || `面板_${idx}`,
                spot: p.spot || '正文尾',
                hasHtml: Boolean(p.htmlFile),
                hasScript: Boolean(p.jsFile),
                hasCss: Boolean(p.cssFile),
            }));
            res.json({ ok: true, worldBook: cfg.worldBook, panels });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 2. 装配并返回指定面板的自包含沙箱 HTML 文档（供 <iframe srcdoc> 使用）
    router.get('/saves/:saveId/card-doc/:idx', async (req, res) => {
        try {
            const { userRoot, saveDir } = resolveSave(req);
            const idx = Number.parseInt(String(req.params.idx || '0'), 10) || 0;
            const cfg = await readSaveConfig(saveDir);
            const worldDir = path.join(userRoot, 'worlds', cfg.worldBook);
            const schema = await loadWorldSchema(worldDir);
            const panel = schema?.panels?.[idx];
            if (!panel) {
                res.status(404).json({ ok: false, message: `未找到第 ${idx} 块面板声明` });
                return;
            }
            const doc = await buildCardDocument(worldDir, panel, idx);
            res.json({ ok: true, ...doc });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 3. 卡存.json 分块读写（宿主必须按 e.source 识别后的 panelName 传参）
    router.get('/saves/:saveId/card-store', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const panelName = sanitizeSegment(String(req.query.panel || 'default'), 60);
            const data = await readPanelStoreSlot(saveDir, panelName);
            res.json({ ok: true, panel: panelName, data });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/saves/:saveId/card-store', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const panelName = sanitizeSegment(String(req.body?.panel || 'default'), 60);
            const saved = await writePanelStoreSlot(saveDir, panelName, req.body?.data || {});
            res.json({ ok: true, panel: panelName, data: saved });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 4. 沙箱面板变量操作（严格走 M04 applyUiVarOp 校验并落盘）
    router.post('/saves/:saveId/card-vars', async (req, res) => {
        try {
            const { userRoot, saveDir } = resolveSave(req);
            const cfg = await readSaveConfig(saveDir);
            const worldDir = path.join(userRoot, 'worlds', cfg.worldBook);
            const schema = await loadWorldSchema(worldDir);
            if (!schema) {
                res.status(404).json({ ok: false, message: '该世界书未声明变量树' });
                return;
            }
            const varPath = path.join(saveDir, '变量.json');
            const sceneMeta = await readSceneMeta(saveDir);
            const state = normalizeVars(schema, await readJsonSafe(varPath, {}), sceneMeta);
            const rawOps = Array.isArray(req.body?.ops) ? req.body.ops : [req.body];
            const normalizedOps = [];
            for (const item of rawOps) {
                if (!item || typeof item !== 'object')
                    continue;
                if (item['做']) {
                    normalizedOps.push(item);
                    continue;
                }
                const op = String(item.op || '');
                const p = String(item.path || '');
                if (op === 'set')
                    normalizedOps.push({ 做: '设', 路: p, 值: item.value });
                else if (op === 'add')
                    normalizedOps.push({ 做: '加', 路: p, 值: Number(item.value || 0) });
                else if (op === 'push')
                    normalizedOps.push({ 做: '增', 路: p, 值: item.value, 键: item.key });
                else if (op === 'del')
                    normalizedOps.push({ 做: '删', 路: p, 键: String(item.value ?? item.key ?? '') });
            }
            const result = applyUiVarOps(schema, state, normalizedOps, sceneMeta);
            await writeJsonAtomic(varPath, stripDerivedForSave(schema, result.nextState));
            res.json({ ok: true, vars: result.nextState, changes: result.changes, errors: result.errors });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 5. 追加下轮既成事实旁白（正文/T{N}_旁白.md）
    router.post('/saves/:saveId/card-narr', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const text = String(req.body?.text || '').trim();
            if (!text) {
                res.status(400).json({ ok: false, message: '旁白内容不能为空' });
                return;
            }
            const turns = await listTurnNumbers(saveDir);
            const nextTurn = (turns.length > 0 ? turns[turns.length - 1] : 0) + 1;
            const narrPath = path.join(saveDir, '正文', `${padTurn(nextTurn)}_旁白.md`);
            await ensureDir(path.dirname(narrPath));
            const old = (await readTextSafe(narrPath)).trim();
            await writeAtomic(narrPath, `${old ? `${old}\n` : ''}${text}\n`);
            res.json({ ok: true, nextTurn });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 6. 读取最近 N 轮正文供面板使用
    router.get('/saves/:saveId/card-body', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const count = Math.min(10, Math.max(1, Number.parseInt(String(req.query.count || '1'), 10) || 1));
            const nums = (await listTurnNumbers(saveDir)).slice(-count);
            const items = [];
            for (const n of nums) {
                items.push({ turn: n, body: await readTextSafe(turnBodyPath(saveDir, n)) });
            }
            res.json({ ok: true, items });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 6b. 只读叙事上下文查询（供大前端卡把 Narramem 当 Web 后端使用，零 DOM 依赖）
    router.get('/saves/:saveId/card-context', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const kind = String(req.query.kind || 'scene');
            if (kind === 'scene') {
                res.json({ ok: true, scene: await readTextSafe(path.join(saveDir, 'scene.md')) });
                return;
            }
            if (kind === 'chars') {
                const name = String(req.query.name || '').trim();
                const dir = path.join(saveDir, 'characters');
                if (name) {
                    const safe = sanitizeSegment(name, 40);
                    res.json({ ok: true, name: safe, content: await readTextSafe(path.join(dir, `${safe}.md`)) });
                    return;
                }
                const files = (await exists(dir)) ? (await fs.readdir(dir)).filter((f) => f.endsWith('.md')).sort() : [];
                const list = await Promise.all(files.map(async (f) => ({ name: f.replace(/\.md$/i, ''), content: await readTextSafe(path.join(dir, f)) })));
                res.json({ ok: true, characters: list });
                return;
            }
            if (kind === 'timeline') {
                const count = Math.min(30, Math.max(1, Number.parseInt(String(req.query.count || '10'), 10) || 10));
                const dir = path.join(saveDir, 'timeline');
                const files = (await exists(dir)) ? (await fs.readdir(dir)).filter((f) => f.endsWith('.md')).sort().slice(-count) : [];
                const items = await Promise.all(files.map(async (f) => ({ file: f, content: await readTextSafe(path.join(dir, f)) })));
                res.json({ ok: true, items });
                return;
            }
            res.status(400).json({ ok: false, message: `未知上下文类型：${kind}` });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 7. 面板轻量 AI 问答（酒馆.问 / 酒馆.后台，不落盘不惊动叙忆）
    router.post('/saves/:saveId/card-ai', async (req, res) => {
        try {
            const { stReq, userRoot, saveDir } = resolveSave(req);
            const mode = req.body?.mode === 'bg' ? 'bg' : 'ask';
            const prompt = String(req.body?.prompt || req.body?.task || '').trim();
            if (!prompt) {
                res.status(400).json({ ok: false, message: '提示词不能为空' });
                return;
            }
            const cfg = await readSaveConfig(saveDir);
            const worldDir = path.join(userRoot, 'worlds', cfg.worldBook);
            const parts = [];
            if (req.body?.withWorld) {
                const cards = await scanWorldCardFiles(worldDir);
                const prefix = buildAlwaysWorldPrefix(cards, cfg.userRole);
                if (prefix)
                    parts.push(`<世界观>\n${prefix.slice(0, 6000)}\n</世界观>`);
            }
            if (req.body?.withVars) {
                const vars = await readJsonSafe(path.join(saveDir, '变量.json'), {});
                parts.push(`<当前变量>\n${JSON.stringify(vars)}\n</当前变量>`);
            }
            parts.push(prompt);
            const messages = [
                {
                    role: 'system',
                    content: mode === 'bg'
                        ? '你是卡片后台计算助手。严格按要求输出结果，不要废话。' +
                            (req.body?.format === 'json' ? '只返回合法 JSON。' : '')
                        : '你是轻量问答助手，简洁准确回答问题。',
                },
                { role: 'user', content: parts.join('\n\n') },
            ];
            let out = '';
            for await (const ev of runAgent({
                agentId: mode === 'bg' ? 'cardbg' : 'ask',
                userDirs: stReq.user?.directories,
                userDataRoot: userRoot,
                messages,
                toolRounds: 0,
            })) {
                if (ev.type === 'error')
                    throw new Error(ev.text);
                if (ev.type === 'result')
                    out = ev.body;
            }
            res.json({ ok: true, text: out.trim() });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 8. 世界书素材过桥读取（严格防路径穿越）
    router.get('/worlds/:worldName/asset/*', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const worldName = sanitizeSegment(String(req.params.worldName || ''), 60);
            const rel = String(req.params[0] || '').trim();
            const worldDir = path.join(userRoot, 'worlds', worldName);
            const full = resolveSafeWorldSubpath(worldDir, path.join('素材', rel));
            if (!full || !(await exists(full))) {
                res.status(404).json({ ok: false, message: '素材不存在或路径非法' });
                return;
            }
            const buf = await fs.readFile(full);
            res.setHeader('Content-Type', guessMime(full));
            res.send(buf);
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 9. M09 挑句独立收藏（独立存 收藏.json，绝不进模型上下文）
    router.get('/saves/:saveId/fav', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const items = await readJsonSafe(path.join(saveDir, FAV_FILE), []);
            res.json({ ok: true, items: Array.isArray(items) ? items : [] });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/saves/:saveId/fav', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const text = String(req.body?.text || '').trim();
            const turn = Number.parseInt(String(req.body?.turn || '0'), 10) || 0;
            if (!text) {
                res.status(400).json({ ok: false, message: '收藏句子不能为空' });
                return;
            }
            const favPath = path.join(saveDir, FAV_FILE);
            const items = await readJsonSafe(favPath, []);
            const item = {
                id: `fav_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                turn,
                text,
                note: String(req.body?.note || '').trim() || undefined,
                createdAt: new Date().toISOString(),
            };
            items.unshift(item);
            await writeJsonAtomic(favPath, items);
            res.json({ ok: true, item, items });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.delete('/saves/:saveId/fav/:favId', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const favId = String(req.params.favId || '');
            const favPath = path.join(saveDir, FAV_FILE);
            const items = await readJsonSafe(favPath, []);
            const next = items.filter((x) => x.id !== favId);
            await writeJsonAtomic(favPath, next);
            res.json({ ok: true, items: next });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
}
//# sourceMappingURL=card-routes.js.map