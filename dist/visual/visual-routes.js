import path from 'node:path';
import { maskSecret } from '../gateway/st-bridge.js';
import { getUserHandle, getUserNarramemRoot, sanitizeSegment } from '../kernel/paths.js';
import { readSaveConfig } from '../world/world-service.js';
import { listLookNames, patchLookManually, readLook } from './designer.js';
import { deleteIllusBlock, generateMoreIllusBlocks, readIllusList, updateIllusSeed, } from './illus-director.js';
import { NaiImageBackend, resolveEffectiveNaiToken } from './image-gateway.js';
import { checkNaiFreeTierWarning, readNaiConfig, validateCardDrawSize, writeNaiConfig, } from './nai-payload.js';
export function registerVisualRoutes(router, visualQueue, opts = {}) {
    const stRoot = opts.stRoot || process.cwd();
    const backend = opts.backend || new NaiImageBackend();
    function resolveSave(req) {
        const stReq = req;
        const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
        const userHandle = getUserHandle(stReq);
        const saveId = sanitizeSegment(String(req.params.saveId || ''), 60);
        const saveDir = path.join(userRoot, 'saves', saveId);
        const saveKey = `${userHandle}::${saveId}`;
        return { stReq, userRoot, userHandle, saveId, saveDir, saveKey };
    }
    // 1. 读写 NAI 生图配置（绝不回传明文 Token，同时提示是否自动复用了 ST 原生 NovelAI 密钥）
    router.get('/visual/nai-config', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const conf = await readNaiConfig(userRoot);
            const resolved = await resolveEffectiveNaiToken(conf, stReq.user?.directories, stRoot);
            res.json({
                ok: true,
                config: {
                    ...conf,
                    token: undefined,
                    hasToken: Boolean(resolved.token),
                    tokenSource: resolved.source,
                    maskedToken: maskSecret(resolved.token),
                },
                freeTierWarning: checkNaiFreeTierWarning(conf),
            });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/visual/nai-config', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const saved = await writeNaiConfig(userRoot, req.body || {});
            res.json({
                ok: true,
                freeTierWarning: checkNaiFreeTierWarning(saved),
            });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 2. 查询 NAI 额度 / Anlas
    router.get('/visual/nai-quota', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const conf = await readNaiConfig(userRoot);
            const { token } = await resolveEffectiveNaiToken(conf, stReq.user?.directories, stRoot);
            if (!backend.queryQuota) {
                res.json({ ok: false, message: '当前生图后端不支持额度查询' });
                return;
            }
            const quota = await backend.queryQuota(conf.endpoint, token);
            res.json(quota);
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 3. 角色外观 JSON 读取与玩家手改（自动写入手改格锁）
    router.get('/saves/:saveId/looks', async (req, res) => {
        try {
            const { saveDir, saveKey } = resolveSave(req);
            const names = await listLookNames(saveDir);
            const looks = {};
            for (const n of names) {
                looks[n] = await readLook(saveDir, n);
            }
            res.json({ ok: true, looks, activeVisual: visualQueue.getActive(saveKey) });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.patch('/saves/:saveId/looks/:name', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const charName = String(req.params.name || '').trim();
            const updated = await patchLookManually(saveDir, charName, req.body || {});
            res.json({ ok: true, name: charName, look: updated });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 4. 获取某轮全部插画块元数据（含 seed 与段号）
    router.get('/saves/:saveId/illus/:turn', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const turn = Number.parseInt(String(req.params.turn || '0'), 10);
            const blocks = await readIllusList(saveDir, turn);
            res.json({ ok: true, turn, blocks });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 5. 手点生成 1~3 幕插画提示词（追加写入，不覆盖已有插画）
    router.post('/saves/:saveId/illus/:turn/generate-more', async (req, res) => {
        try {
            const { stReq, userRoot, saveDir } = resolveSave(req);
            const turn = Number.parseInt(String(req.params.turn || '0'), 10);
            const count = Number(req.body?.count || 2);
            const cfg = await readSaveConfig(saveDir);
            const result = await generateMoreIllusBlocks({
                saveDir,
                turn,
                userRole: cfg.userRole,
                count,
                userDirs: stReq.user?.directories,
                userNarramemRoot: userRoot,
            });
            res.json({ ok: true, turn, added: result.added.length, blocks: result.blocks });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 5.5 删除单张插画块（支持按 seed 或 idx 定位）
    router.post('/saves/:saveId/illus/:turn/delete', async (req, res) => {
        try {
            const { saveDir } = resolveSave(req);
            const turn = Number.parseInt(String(req.params.turn || '0'), 10);
            const idx = Number.parseInt(String(req.body?.idx ?? '-1'), 10);
            const seed = req.body?.seed !== undefined ? Number(req.body.seed) : undefined;
            const result = await deleteIllusBlock(saveDir, turn, idx, seed);
            res.json({ ok: true, turn, deleted: result.deleted, blocks: result.blocks });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 6. 代理出图（零图片字节落盘，直接返回二进制 PNG/WebP + X-Seed 头）
    router.post('/saves/:saveId/illus/:turn/draw', async (req, res) => {
        try {
            const { stReq, userRoot, saveDir, saveKey } = resolveSave(req);
            const turn = Number.parseInt(String(req.params.turn || '0'), 10);
            const idx = Number.parseInt(String(req.body?.idx ?? '0'), 10) || 0;
            const origSeed = req.body?.origSeed !== undefined ? Number(req.body.origSeed) : undefined;
            const reroll = Boolean(req.body?.reroll);
            const list = await readIllusList(saveDir, turn);
            let targetIdx = idx;
            if (origSeed !== undefined && Number.isFinite(origSeed) && origSeed > 0) {
                const hit = list.findIndex((x) => Number(x.seed || 0) === origSeed);
                if (hit >= 0)
                    targetIdx = hit;
            }
            if (targetIdx < 0 || targetIdx >= list.length) {
                res.status(404).json({ ok: false, message: `该轮不存在第 ${idx + 1} 张插画提示词` });
                return;
            }
            const block = list[targetIdx];
            const conf = await readNaiConfig(userRoot);
            const { token } = await resolveEffectiveNaiToken(conf, stReq.user?.directories, stRoot);
            const seedOverride = reroll
                ? Math.floor(Math.random() * 4_294_967_294) + 1
                : req.body?.seed !== undefined
                    ? Number(req.body.seed)
                    : block.seed;
            const out = await backend.generate({
                cacheKey: `${saveKey}::T${turn}::s${seedOverride}`,
                config: conf,
                token,
                block,
                seedOverride,
                useCache: !reroll,
            });
            if (reroll) {
                await updateIllusSeed(saveDir, turn, targetIdx, out.seed, origSeed);
            }
            res.setHeader('Content-Type', out.contentType);
            res.setHeader('X-Seed', String(out.seed));
            res.setHeader('X-Cache', out.cached ? 'HIT' : 'MISS');
            res.setHeader('Cache-Control', 'no-store');
            res.send(out.buffer);
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 7. M10 沙箱卡图专用接口（套用用户 NAI 设置、校验 256~2048 & 64 倍数）
    router.post('/visual/card-draw', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const body = req.body || {};
            const positive = String(body.positive || body['正向'] || '').trim();
            const negative = String(body.negative || body['反向'] || '').trim();
            if (!positive) {
                res.status(400).json({ ok: false, message: '卡图缺少正向提示词' });
                return;
            }
            const conf = await readNaiConfig(userRoot);
            const size = body.width || body['宽'] || body.height || body['高']
                ? validateCardDrawSize(body.width ?? body['宽'] ?? conf.width, body.height ?? body['高'] ?? conf.height)
                : { width: conf.width, height: conf.height };
            const { token } = await resolveEffectiveNaiToken(conf, stReq.user?.directories, stRoot);
            const seed = body.seed !== undefined ? Number(body.seed) : Math.floor(Math.random() * 4_294_967_295);
            const out = await backend.generate({
                cacheKey: `card::${String(body.key || body['键'] || 'anon')}`,
                config: { ...conf, width: size.width, height: size.height },
                token,
                block: { positive, negative_prompt: negative, seed },
                seedOverride: seed,
                useCache: true,
            });
            res.setHeader('Content-Type', out.contentType);
            res.setHeader('X-Seed', String(out.seed));
            res.setHeader('Cache-Control', 'no-store');
            res.send(out.buffer);
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
}
//# sourceMappingURL=visual-routes.js.map