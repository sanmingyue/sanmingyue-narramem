import fs from 'node:fs/promises';
import path from 'node:path';
import { NarramemError } from '@narramem/shared';
import { BUILTIN_AGENT_PRESET, BUILTIN_AGENT_PRESET_ID, detectPresetConflicts, extractSamplingFromStPreset, inspectPresetEntries, REGEX_PLACEMENT, resolveEffectivePostProcessing, runRegexScripts, } from '@narramem/prompt-core';
import { splitFront } from '@narramem/world-core';
import { parseVarDecl } from '@narramem/vars-core';
import { getUserHandle, getUserNarramemRoot, sanitizeSegment } from '../kernel/paths.js';
import { exists, readJsonSafe, readTextSafe, writeAtomic, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { bootstrapSave, listWorlds, readCardMeta, readSaveConfig, scanWorldCardFiles } from '../world/world-service.js';
import { importPngBufferSmart, listStLibraryCards, stLibraryPngFileName } from '../studio/st-library-sync.js';
import { addOrImportCustomRegex, collectManagedRegexScripts, createOrImportUserScripts, deleteCustomRegex, deleteUserScript, extractLegacyPresetHelperScripts, readUserScripts, setRegexOverride, updateCustomRegex, updateUserScript, } from './extensions-store.js';
import { deleteNarramemPersona, listNarramemPersonas, listStNativePersonas, readNarramemPersona, resolveSaveUserPersona, saveNarramemPersona, setDefaultPersonaName, writeSaveUserPersona, } from './persona-store.js';
import { readPlayActivity, removeSaveActivity, touchSaveActivity, updateSaveActivityMeta, updateWorldActivityMeta, } from './play-activity.js';
import { readPresentNames, readSceneMeta } from './scribe-lander.js';
import { eraseTurn, listTurnNumbers, listVersions, pickVersion, readStaleQueue, rewindTo, turnBodyPath, turnInputPath, } from './snapshot-manager.js';
async function resolveStPresetsDir(stReq) {
    const dirs = stReq.user?.directories;
    if (dirs?.openaiSettings)
        return dirs.openaiSettings;
    if (dirs?.root)
        return path.join(dirs.root, 'OpenAI Settings');
    return path.join(process.cwd(), 'data', 'default-user', 'OpenAI Settings');
}
async function readAllPresetOverrides(userRoot) {
    return readJsonSafe(path.join(userRoot, 'preset-overrides.json'), {});
}
async function writeAllPresetOverrides(userRoot, data) {
    await writeJsonAtomic(path.join(userRoot, 'preset-overrides.json'), data);
}
async function loadStPresetByName(stReq, name) {
    const target = String(name || '').replace(/\.json$/i, '');
    if (!target)
        return undefined;
    if (target === BUILTIN_AGENT_PRESET_ID || target === '__narramem_agent_preset__') {
        return BUILTIN_AGENT_PRESET;
    }
    const dir = await resolveStPresetsDir(stReq);
    if (!(await exists(dir)))
        return undefined;
    const files = (await fs.readdir(dir)).filter((f) => f.toLowerCase().endsWith('.json'));
    const matched = files.find((f) => f.replace(/\.json$/i, '') === target) ||
        files.find((f) => f.replace(/\.json$/i, '').trim() === target.trim());
    if (!matched)
        return undefined;
    return readJsonSafe(path.join(dir, matched), undefined);
}
export function registerRuntimeRoutes(router, orchestrator, opts = {}) {
    async function collectSavesWithActivity(root) {
        const savesRoot = path.join(root, 'saves');
        const activity = await readPlayActivity(root);
        const saves = [];
        if (await exists(savesRoot)) {
            const entries = await fs.readdir(savesRoot, { withFileTypes: true });
            for (const e of entries) {
                if (!e.isDirectory() || e.name.startsWith('.'))
                    continue;
                const saveDir = path.join(savesRoot, e.name);
                const cfg = await readSaveConfig(saveDir);
                const turns = await listTurnNumbers(saveDir);
                const sceneMeta = await readSceneMeta(saveDir);
                const present = await readPresentNames(saveDir);
                const stat = await fs.stat(saveDir);
                const act = activity.saves[e.name];
                const lastPlayedAt = act?.lastPlayedAt || stat.mtime.toISOString();
                saves.push({
                    saveId: e.name,
                    displayName: act?.displayName || e.name,
                    worldBook: cfg.worldBook,
                    userRole: cfg.userRole,
                    turns: turns.length > 0 ? Math.max(...turns) : 0,
                    day: sceneMeta.day || 1,
                    location: sceneMeta.location || '',
                    time: sceneMeta.time || '',
                    present,
                    updatedAt: lastPlayedAt,
                    lastPlayedAt,
                    lastPreview: act?.lastPreview || '',
                    pinned: Boolean(act?.pinned),
                });
            }
        }
        // 严格按「置顶优先 + 真实 MRU 游玩时间倒序」排列
        saves.sort((a, b) => {
            if (a.pinned !== b.pinned)
                return a.pinned ? -1 : 1;
            return b.lastPlayedAt.localeCompare(a.lastPlayedAt);
        });
        // 构建父子级「正在玩的卡 → 下挂已有存档」（按卡维度 MRU 排序）
        const groupMap = new Map();
        for (const s of saves) {
            if (!s.worldBook)
                continue;
            const list = groupMap.get(s.worldBook) || [];
            list.push(s);
            groupMap.set(s.worldBook, list);
        }
        const activeCards = Array.from(groupMap.entries()).map(([worldName, list]) => {
            const wAct = activity.worlds[worldName];
            const latest = list[0];
            const cardPinned = Boolean(wAct?.pinned) || list.some((x) => x.pinned);
            const lastPlayedAt = [wAct?.lastPlayedAt || '', latest.lastPlayedAt].sort().pop() || latest.lastPlayedAt;
            return {
                worldName,
                lastPlayedAt,
                pinned: cardPinned,
                favorite: Boolean(wAct?.favorite),
                latestSaveId: latest.saveId,
                saveCount: list.length,
                saves: list,
            };
        });
        activeCards.sort((a, b) => {
            if (a.pinned !== b.pinned)
                return a.pinned ? -1 : 1;
            return b.lastPlayedAt.localeCompare(a.lastPlayedAt);
        });
        return { saves, activeCards, activity };
    }
    // 1. 统一角色卡库：叙忆原生世界书 + 原生 SillyTavern 角色卡库（融合 MRU 在玩状态与下挂存档）
    router.get('/worlds', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const [rawWorlds, saveBundle] = await Promise.all([listWorlds(root), collectSavesWithActivity(root)]);
            const worldNames = new Set(rawWorlds.map((w) => w.name));
            const stLibraryCards = await listStLibraryCards(stReq.user?.directories, worldNames);
            const syncedFiles = new Set(stLibraryCards.filter((c) => c.kind === 'narramem').map((c) => c.fileName));
            const activeByWorld = new Map(saveBundle.activeCards.map((c) => [c.worldName, c]));
            const worlds = rawWorlds.map((w) => {
                const expectedFile = stLibraryPngFileName(w.name);
                const wAct = saveBundle.activity.worlds[w.name];
                const grp = activeByWorld.get(w.name);
                return {
                    ...w,
                    stSynced: syncedFiles.has(expectedFile),
                    stFileName: expectedFile,
                    lastPlayedAt: grp?.lastPlayedAt || wAct?.lastPlayedAt || '',
                    latestSaveId: grp?.latestSaveId || '',
                    saveCount: grp?.saveCount || 0,
                    saves: grp?.saves || [],
                    favorite: Boolean(wAct?.favorite),
                    pinned: Boolean(wAct?.pinned),
                };
            });
            // 默认按 MRU 顺序（置顶/最近游玩在前，未玩按名称）返回
            worlds.sort((a, b) => {
                if (a.pinned !== b.pinned)
                    return a.pinned ? -1 : 1;
                if (a.lastPlayedAt !== b.lastPlayedAt)
                    return b.lastPlayedAt.localeCompare(a.lastPlayedAt);
                return a.name.localeCompare(b.name, 'zh-CN');
            });
            res.json({ ok: true, worlds, stLibraryCards, activeCards: saveBundle.activeCards });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 1c. 收藏或置顶某张角色卡
    router.patch('/worlds/:world/meta', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const worldName = sanitizeSegment(String(req.params.world || ''), 60);
            if (!worldName) {
                res.status(400).json({ ok: false, message: '角色卡名称无效' });
                return;
            }
            const meta = await updateWorldActivityMeta(root, worldName, {
                favorite: req.body?.favorite,
                pinned: req.body?.pinned,
            });
            res.json({ ok: true, worldName, meta });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 1d. 删除叙忆角色卡（仅删除 narramem/worlds/<卡名>，不动原版酒馆 PNG 与已有存档）
    router.delete('/worlds/:world', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const worldName = sanitizeSegment(String(req.params.world || ''), 60);
            const worldsRoot = path.resolve(root, 'worlds');
            const worldDir = path.resolve(worldsRoot, worldName);
            if (!worldDir.startsWith(worldsRoot + path.sep) || !(await exists(worldDir))) {
                res.status(404).json({ ok: false, message: '角色卡不存在' });
                return;
            }
            await fs.rm(worldDir, { recursive: true, force: true });
            res.json({ ok: true, deleted: worldName });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 1b. 当前世界书全部只读条目（供游玩页右侧「世界书」标签直接查阅，无需切页进写卡工坊）
    router.get('/worlds/:world/entries', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const worldName = sanitizeSegment(String(req.params.world || ''), 60);
            const worldDir = path.join(root, 'worlds', worldName);
            if (!(await exists(worldDir))) {
                res.status(404).json({ ok: false, message: '世界书不存在' });
                return;
            }
            const cards = await scanWorldCardFiles(worldDir);
            const entries = await Promise.all(cards
                .filter((c) => c.type !== '变量')
                .map(async (c) => {
                const raw = await readTextSafe(path.join(worldDir, c.relPath));
                const { meta, body } = splitFront(raw);
                return {
                    path: c.relPath,
                    title: String(meta.title || meta.name || c.name || path.basename(c.relPath, '.md')),
                    type: c.type || '条目',
                    always: c.type === '世界' || Boolean(meta.always || meta['常驻'] || meta['加载'] === '常驻'),
                    tags: c.tags || [],
                    summary: c.summary || body.replace(/\s+/g, ' ').trim().slice(0, 110),
                    content: body.trim(),
                };
            }));
            res.json({ ok: true, worldName, entries });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 2. 存档列表（按真实 MRU 排序 + 父子级 activeCards 分组）
    router.get('/saves', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const { saves, activeCards } = await collectSavesWithActivity(root);
            res.json({ ok: true, saves, activeCards });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 2b. 存档重命名与置顶
    router.patch('/saves/:saveId', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const saveId = sanitizeSegment(req.params.saveId || '', 50);
            const saveDir = path.join(root, 'saves', saveId);
            if (!(await exists(saveDir))) {
                res.status(404).json({ ok: false, message: '存档不存在' });
                return;
            }
            const cfg = await readSaveConfig(saveDir);
            const entry = await updateSaveActivityMeta(root, saveId, {
                worldBook: cfg.worldBook,
                pinned: req.body?.pinned,
                displayName: req.body?.displayName,
            });
            res.json({ ok: true, saveId, meta: entry });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 2c. 删除指定存档（安全校验目录边界 + 同步清理活动账本）
    router.delete('/saves/:saveId', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const saveId = sanitizeSegment(req.params.saveId || '', 50);
            const savesRoot = path.resolve(root, 'saves');
            const saveDir = path.resolve(savesRoot, saveId);
            if (!saveDir.startsWith(savesRoot + path.sep) || !(await exists(saveDir))) {
                res.status(404).json({ ok: false, message: '存档不存在' });
                return;
            }
            const saveKey = `${getUserHandle(stReq)}::${saveId}`;
            orchestrator.stopWriter(saveKey);
            orchestrator.stopBackground(saveKey);
            await orchestrator.waitStateIdle(saveKey, 3000);
            await fs.rm(saveDir, { recursive: true, force: true });
            await removeSaveActivity(root, saveId);
            res.json({ ok: true, deleted: saveId });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 3. 零 Token 开新局建档（自动记录 MRU 活动 + 落地本局用户人设快照）
    router.post('/saves/bootstrap', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const { worldName, userRole, roleSource, roleMode, roleSummary, roleBody, openingName, saveId } = req.body || {};
            const out = await bootstrapSave(root, { worldName, userRole, roleSource, openingName, saveId });
            // 若选择了身份卡或提供了人设正文，立即固化本局人设快照 `<saveDir>/玩家人设.md`
            if (roleBody || roleMode === 'narrator' || roleSource) {
                const resolved = await resolveSaveUserPersona({
                    saveDir: out.saveDir,
                    userNarramemRoot: root,
                    userDirs: stReq.user?.directories,
                    userRole: String(userRole || ''),
                    roleSource: roleSource ? String(roleSource) : '',
                });
                const finalBody = typeof roleBody === 'string' && roleBody.trim() ? roleBody.trim() : resolved.body;
                const finalMode = roleMode === 'narrator' || roleMode === 'character' ? roleMode : resolved.mode;
                const finalSummary = typeof roleSummary === 'string' && roleSummary.trim() ? roleSummary.trim() : resolved.summary;
                if (finalBody || finalMode === 'narrator') {
                    await writeSaveUserPersona(out.saveDir, {
                        userRole: String(userRole || resolved.userRole || '玩家'),
                        mode: finalMode,
                        summary: finalSummary,
                        body: finalBody,
                        source: roleSource ? String(roleSource) : resolved.source,
                    });
                }
            }
            await touchSaveActivity(root, {
                saveId: out.saveId,
                worldBook: String(worldName || ''),
                lastTurn: 0,
            }).catch(() => { });
            res.json({ ok: true, ...out });
        }
        catch (err) {
            const status = err instanceof NarramemError ? err.status : 500;
            res.status(status).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 4. 读取存档全部楼层、角色当前状态、变量与待补信息
    router.get('/saves/:saveId/turns', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const saveId = sanitizeSegment(req.params.saveId || '', 50);
            const saveDir = path.join(root, 'saves', saveId);
            if (!(await exists(saveDir))) {
                res.status(404).json({ ok: false, message: '存档不存在' });
                return;
            }
            const cfg = await readSaveConfig(saveDir);
            const nums = await listTurnNumbers(saveDir);
            const turns = await Promise.all(nums.map(async (n) => {
                const input = (await readTextSafe(turnInputPath(saveDir, n))).trim();
                const body = (await readTextSafe(turnBodyPath(saveDir, n))).trim();
                const ver = await listVersions(saveDir, n);
                return {
                    turn: n,
                    input,
                    body,
                    versions: ver.list.length || (body ? 1 : 0),
                    at: ver.current || (body ? 1 : 0),
                };
            }));
            const present = await readPresentNames(saveDir);
            const characters = [];
            const charDir = path.join(saveDir, 'characters');
            if (await exists(charDir)) {
                for (const f of (await fs.readdir(charDir)).filter((x) => x.endsWith('.md')).sort()) {
                    const name = f.replace(/\.md$/i, '');
                    characters.push({
                        name,
                        content: await readTextSafe(path.join(charDir, f)),
                        present: present.includes(name),
                    });
                }
            }
            const worldDir = path.join(root, 'worlds', cfg.worldBook);
            const cardMeta = await readCardMeta(worldDir);
            let varSchema = null;
            if (await exists(worldDir)) {
                const worldCards = await scanWorldCardFiles(worldDir).catch(() => []);
                const varCard = worldCards.find((c) => c.type === '变量');
                if (varCard) {
                    const rawVar = await readTextSafe(path.join(worldDir, varCard.relPath));
                    const parsed = parseVarDecl(rawVar);
                    varSchema = {
                        groups: parsed.groups,
                        rules: parsed.rules,
                        panels: parsed.panels,
                    };
                }
            }
            const stReq = req;
            if (String(req.query.touch || '') === '1') {
                const lastT = turns.length > 0 ? turns[turns.length - 1] : undefined;
                await touchSaveActivity(root, {
                    saveId,
                    worldBook: cfg.worldBook,
                    lastTurn: lastT?.turn ?? 0,
                    lastPreview: (lastT?.body || '').replace(/\s+/g, ' ').trim().slice(0, 70),
                }).catch(() => { });
            }
            const activeRun = orchestrator.getRun(`${getUserHandle(stReq)}::${saveId}`);
            res.json({
                ok: true,
                config: cfg,
                turns,
                running: Boolean(activeRun && !activeRun.isFinished),
                scene: await readTextSafe(path.join(saveDir, 'scene.md')),
                sceneMeta: await readSceneMeta(saveDir),
                present,
                vars: await readJsonSafe(path.join(saveDir, '变量.json'), {}),
                varSchema,
                characters,
                stale: await readStaleQueue(saveDir),
                bodyStyles: cardMeta['正文样式'] || [],
            });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 4b. 保留玩家熟悉的手改正文操作（编辑指定楼层正文）
    router.patch('/saves/:saveId/turns/:turn', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
            const turn = Number.parseInt(String(req.params.turn || '0'), 10);
            const body = String(req.body?.body ?? '');
            if (Number.isNaN(turn) || turn < 0) {
                res.status(400).json({ ok: false, message: '轮次号无效' });
                return;
            }
            await writeAtomic(turnBodyPath(saveDir, turn), body.trimEnd() + '\n');
            res.json({ ok: true, turn });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 5. 按需一键导出为传统 SillyTavern .jsonl（零运行时污染替代方案）
    router.get('/saves/:saveId/export-jsonl', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const saveId = sanitizeSegment(req.params.saveId || '', 50);
            const saveDir = path.join(root, 'saves', saveId);
            const cfg = await readSaveConfig(saveDir);
            const nums = await listTurnNumbers(saveDir);
            const lines = [
                JSON.stringify({
                    user_name: cfg.userRole,
                    character_name: cfg.worldBook,
                    create_date: new Date().toISOString(),
                    chat_metadata: { exported_by: 'narramem', save_id: saveId },
                }),
            ];
            for (const n of nums) {
                const u = (await readTextSafe(turnInputPath(saveDir, n))).trim();
                const a = (await readTextSafe(turnBodyPath(saveDir, n))).trim();
                if (n > 0 && u) {
                    lines.push(JSON.stringify({ name: cfg.userRole, is_user: true, is_system: false, mes: u }));
                }
                if (a) {
                    lines.push(JSON.stringify({ name: cfg.worldBook, is_user: false, is_system: false, mes: a }));
                }
            }
            res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(saveId)}.jsonl"`);
            res.send(lines.join('\n') + '\n');
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 6. 读取内置 Agent 预设 + 用户 SillyTavern 原生预设列表与冲突巡检（只读不破坏原文件）
    router.get('/st-presets', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const allOverrides = await readAllPresetOverrides(userRoot);
            const presets = [];
            // 内置「叙忆 · Agent 预设（三明月原著）」，玩家可自由开关条目，选自己的 ST 预设时会被 100% 替换
            const builtinOv = allOverrides[BUILTIN_AGENT_PRESET_ID] || {};
            presets.push({
                name: BUILTIN_AGENT_PRESET_ID,
                isBuiltin: true,
                sampling: { ...extractSamplingFromStPreset(BUILTIN_AGENT_PRESET), ...(builtinOv.samplingOverrides || {}) },
                conflicts: [],
                promptCount: BUILTIN_AGENT_PRESET.prompts?.length || 0,
                overrideCount: Object.keys(builtinOv.enabledOverrides || {}).length,
            });
            const dir = await resolveStPresetsDir(stReq);
            if (await exists(dir)) {
                const files = (await fs.readdir(dir)).filter((f) => f.toLowerCase().endsWith('.json')).sort();
                for (const f of files) {
                    const j = await readJsonSafe(path.join(dir, f), null);
                    if (!j)
                        continue;
                    const name = f.replace(/\.json$/i, '');
                    const ov = allOverrides[name] || {};
                    presets.push({
                        name,
                        isBuiltin: false,
                        sampling: { ...extractSamplingFromStPreset(j), ...(ov.samplingOverrides || {}) },
                        conflicts: detectPresetConflicts(j, ov.enabledOverrides),
                        promptCount: Array.isArray(j.prompts) ? j.prompts.length : 0,
                        overrideCount: Object.keys(ov.enabledOverrides || {}).length,
                    });
                }
            }
            res.json({ ok: true, presets });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 6b. 读取单个预设的完整条目列表（含默认开关、无损覆盖状态、冲突标示与采样参数）
    router.get('/st-presets/:name/detail', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const name = String(req.params.name || '');
            const preset = await loadStPresetByName(stReq, name);
            if (!preset) {
                res.status(404).json({ ok: false, message: `未找到预设：${name}` });
                return;
            }
            const allOverrides = await readAllPresetOverrides(userRoot);
            const ov = allOverrides[name] || {};
            const inspected = inspectPresetEntries(preset, {
                enabledOverrides: ov.enabledOverrides,
                autoMuteConflicts: true,
            });
            const isBuiltinPreset = name === BUILTIN_AGENT_PRESET_ID;
            const defaultPost = resolveEffectivePostProcessing(preset, 'auto', false);
            res.json({
                ok: true,
                name,
                isBuiltin: isBuiltinPreset,
                entries: inspected.entries,
                conflicts: inspected.conflicts,
                defaultSampling: inspected.defaultSampling,
                samplingOverrides: ov.samplingOverrides || {},
                enabledOverrides: ov.enabledOverrides || {},
                defaultPostProcessing: defaultPost.mode,
                postProcessing: ov.postProcessing || 'auto',
                enableRecallTools: ov.enableRecallTools !== undefined ? ov.enableRecallTools : isBuiltinPreset,
                presetRegexCount: Array.isArray(preset?.extensions?.regex_scripts)
                    ? preset.extensions.regex_scripts.length
                    : 0,
            });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 6c. 保存或重置单个预设的无损覆盖（仅写叙忆侧 preset-overrides.json，绝不修改 ST 原预设）
    router.put('/st-presets/:name/overrides', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const name = String(req.params.name || '');
            const allOverrides = await readAllPresetOverrides(userRoot);
            const prev = allOverrides[name] || {};
            const next = {
                enabledOverrides: req.body?.enabledOverrides !== undefined ? req.body.enabledOverrides : prev.enabledOverrides || {},
                samplingOverrides: req.body?.samplingOverrides !== undefined ? req.body.samplingOverrides : prev.samplingOverrides || {},
                ...(req.body?.postProcessing !== undefined
                    ? { postProcessing: req.body.postProcessing }
                    : prev.postProcessing
                        ? { postProcessing: prev.postProcessing }
                        : {}),
                ...(req.body?.enableRecallTools !== undefined
                    ? { enableRecallTools: Boolean(req.body.enableRecallTools) }
                    : prev.enableRecallTools !== undefined
                        ? { enableRecallTools: prev.enableRecallTools }
                        : {}),
            };
            allOverrides[name] = next;
            await writeAllPresetOverrides(userRoot, allOverrides);
            res.json({ ok: true, name, overrides: next });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.delete('/st-presets/:name/overrides', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const name = String(req.params.name || '');
            const allOverrides = await readAllPresetOverrides(userRoot);
            delete allOverrides[name];
            await writeAllPresetOverrides(userRoot, allOverrides);
            res.json({ ok: true, name });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 7. 发起单轮（NDJSON 流式；自动合并 preset-overrides.json）
    router.post('/turn', async (req, res) => {
        const stReq = req;
        const userHandle = getUserHandle(stReq);
        const root = getUserNarramemRoot(stReq, opts.dataRoot);
        const body = req.body || {};
        const saveId = sanitizeSegment(String(body.saveId || ''), 50);
        let presetConfig = body.presetConfig;
        const presetName = String(body.stPresetName || BUILTIN_AGENT_PRESET_ID);
        if (!presetConfig || presetConfig.mode === 'st-preset') {
            const loaded = await loadStPresetByName(stReq, presetName);
            if (loaded) {
                const allOv = await readAllPresetOverrides(root);
                const ov = allOv[presetName] || {};
                const isBuiltinPreset = presetName === BUILTIN_AGENT_PRESET_ID;
                presetConfig = {
                    mode: 'st-preset',
                    presetName,
                    stPreset: loaded,
                    mutedIdentifiers: Array.isArray(body.mutedIdentifiers) ? body.mutedIdentifiers : [],
                    unmutedIdentifiers: Array.isArray(body.unmutedIdentifiers) ? body.unmutedIdentifiers : [],
                    enabledOverrides: { ...(ov.enabledOverrides || {}), ...(body.enabledOverrides || {}) },
                    samplingOverrides: { ...(ov.samplingOverrides || {}), ...(body.samplingOverrides || {}) },
                    autoMuteConflicts: body.autoMuteConflicts !== false,
                    postProcessing: body.postProcessing || ov.postProcessing || 'auto',
                    enableRecallTools: body.enableRecallTools !== undefined
                        ? Boolean(body.enableRecallTools)
                        : ov.enableRecallTools !== undefined
                            ? ov.enableRecallTools
                            : isBuiltinPreset,
                    recentTurnsKeep: Number(body.recentTurnsKeep || 2),
                };
            }
        }
        const run = orchestrator.startTurn({
            userHandle,
            userNarramemRoot: root,
            userDirs: stReq.user?.directories,
            saveId,
            inputText: String(body.text || ''),
            tier: Number(body.tier || 1),
            note: body.note ? String(body.note) : undefined,
            redoTurn: body.redo ? Number(body.redo) : undefined,
            redoAsk: body.ask ? String(body.ask) : undefined,
            narr: body.narr ? String(body.narr) : undefined,
            presetConfig,
        });
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        const saveDirForTouch = path.join(root, 'saves', saveId);
        const saveCfgForTouch = await readSaveConfig(saveDirForTouch).catch(() => ({ worldBook: '' }));
        if (saveCfgForTouch.worldBook) {
            const preview = String(body.text || '').replace(/\s+/g, ' ').trim();
            await touchSaveActivity(root, {
                saveId,
                worldBook: saveCfgForTouch.worldBook,
                lastPreview: preview ? preview.slice(0, 70) : undefined,
            }).catch(() => { });
        }
        for await (const ev of run.subscribe(0)) {
            if (ev.type === 'done' && saveCfgForTouch.worldBook) {
                await touchSaveActivity(root, {
                    saveId,
                    worldBook: saveCfgForTouch.worldBook,
                    lastTurn: typeof ev.payload?.turn === 'number' ? ev.payload.turn : undefined,
                    lastPreview: String(ev.payload?.text || '').replace(/\s+/g, ' ').trim().slice(0, 70),
                }).catch(() => { });
            }
            if (res.writableEnded)
                break;
            res.write(`${JSON.stringify(ev)}\n`);
        }
        if (!res.writableEnded)
            res.end();
    });
    // 7b. 提示词组装预览（不调模型，自动套用 preset-overrides.json）
    router.post('/saves/:saveId/preview-prompt', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const saveId = sanitizeSegment(req.params.saveId || '', 50);
            const body = req.body || {};
            let presetConfig = body.presetConfig;
            const presetName = String(body.stPresetName || BUILTIN_AGENT_PRESET_ID);
            if (!presetConfig || presetConfig.mode === 'st-preset') {
                const loaded = await loadStPresetByName(stReq, presetName);
                if (loaded) {
                    const allOv = await readAllPresetOverrides(root);
                    const ov = allOv[presetName] || {};
                    presetConfig = {
                        mode: 'st-preset',
                        presetName,
                        stPreset: loaded,
                        mutedIdentifiers: Array.isArray(body.mutedIdentifiers) ? body.mutedIdentifiers : [],
                        unmutedIdentifiers: Array.isArray(body.unmutedIdentifiers) ? body.unmutedIdentifiers : [],
                        enabledOverrides: { ...(ov.enabledOverrides || {}), ...(body.enabledOverrides || {}) },
                        samplingOverrides: { ...(ov.samplingOverrides || {}), ...(body.samplingOverrides || {}) },
                        autoMuteConflicts: body.autoMuteConflicts !== false,
                        postProcessing: (body.postProcessing || ov.postProcessing || 'auto'),
                        enableRecallTools: typeof body.enableRecallTools === 'boolean'
                            ? body.enableRecallTools
                            : typeof ov.enableRecallTools === 'boolean'
                                ? ov.enableRecallTools
                                : presetName === BUILTIN_AGENT_PRESET_ID,
                        recentTurnsKeep: Number(body.recentTurnsKeep || 2),
                    };
                }
            }
            const preview = await orchestrator.previewPrompt({
                userNarramemRoot: root,
                userDirs: stReq.user?.directories,
                saveId,
                inputText: body.text ? String(body.text) : undefined,
                tier: Number(body.tier || 1),
                presetConfig,
            });
            res.json({ ok: true, ...preview });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 8. 断线续流 /follow & 中止
    router.get('/follow', async (req, res) => {
        const stReq = req;
        const saveId = sanitizeSegment(String(req.query.saveId || ''), 50);
        const cursor = Number(req.query.cursor || 0);
        const run = orchestrator.getRun(`${getUserHandle(stReq)}::${saveId}`);
        if (!run) {
            res.status(404).json({ ok: false, message: '没有正在进行的生成任务' });
            return;
        }
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        for await (const ev of run.subscribe(cursor)) {
            if (res.writableEnded)
                break;
            res.write(`${JSON.stringify(ev)}\n`);
        }
        if (!res.writableEnded)
            res.end();
    });
    router.post('/saves/:saveId/stop', (req, res) => {
        const stReq = req;
        const saveId = sanitizeSegment(req.params.saveId || '', 50);
        const key = `${getUserHandle(stReq)}::${saveId}`;
        res.json({ ok: true, stoppedWriter: orchestrator.stopWriter(key), stoppedBg: orchestrator.stopBackground(key) });
    });
    // 9. 多版本切换 / 撤销 / 退回任意楼 / 读取状态
    router.post('/saves/:saveId/version', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
            const { turn, nth } = req.body || {};
            const text = await pickVersion(saveDir, Number(turn), Number(nth));
            res.json({ ok: true, text, meta: await listVersions(saveDir, Number(turn)) });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/saves/:saveId/erase', async (req, res) => {
        try {
            const stReq = req;
            const saveId = sanitizeSegment(req.params.saveId || '', 50);
            const saveKey = `${getUserHandle(stReq)}::${saveId}`;
            orchestrator.stopWriter(saveKey);
            orchestrator.stopBackground(saveKey);
            await orchestrator.waitStateIdle(saveKey, 10_000);
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const saveDir = path.join(root, 'saves', saveId);
            await eraseTurn(saveDir, Number(req.body?.turn));
            res.json({ ok: true });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/saves/:saveId/rewind', async (req, res) => {
        try {
            const stReq = req;
            const saveId = sanitizeSegment(req.params.saveId || '', 50);
            const saveKey = `${getUserHandle(stReq)}::${saveId}`;
            orchestrator.stopWriter(saveKey);
            orchestrator.stopBackground(saveKey);
            await orchestrator.waitStateIdle(saveKey, 10_000);
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const saveDir = path.join(root, 'saves', saveId);
            const out = await rewindTo(saveDir, Number(req.body?.toTurn));
            orchestrator.eventBus.emit('archive:rewound', {
                userHandle: getUserHandle(stReq),
                saveId,
                toTurn: Number(req.body?.toTurn),
            });
            res.json({ ok: true, ...out });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.get('/saves/:saveId/state', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
            const turns = await listTurnNumbers(saveDir);
            const lastTurn = turns.length > 0 ? turns[turns.length - 1] : 0;
            res.json({
                ok: true,
                turns,
                lastTurn,
                lastBody: await readTextSafe(turnBodyPath(saveDir, lastTurn)),
                scene: await readTextSafe(path.join(saveDir, 'scene.md')),
                vars: await readJsonSafe(path.join(saveDir, '变量.json'), {}),
            });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 10. 加写三镜头（hold / zoom / her，NDJSON 流式，不推进时间）
    router.post('/lens', async (req, res) => {
        const stReq = req;
        const userHandle = getUserHandle(stReq);
        const root = getUserNarramemRoot(stReq, opts.dataRoot);
        const body = req.body || {};
        const saveId = sanitizeSegment(String(body.saveId || ''), 50);
        const mode = body.lensMode === 'zoom' || body.lensMode === 'her' ? body.lensMode : 'hold';
        const run = orchestrator.startLens({
            userHandle,
            userNarramemRoot: root,
            userDirs: stReq.user?.directories,
            saveId,
            turn: Number(body.turn || 0),
            lensMode: mode,
            words: Number(body.words || 700),
            quote: body.quote ? String(body.quote) : undefined,
            targetChar: body.targetChar ? String(body.targetChar) : undefined,
            appendToTurn: body.appendToTurn !== false,
        });
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        const saveDirForTouch = path.join(root, 'saves', saveId);
        const saveCfgForTouch = await readSaveConfig(saveDirForTouch).catch(() => ({ worldBook: '' }));
        if (saveCfgForTouch.worldBook) {
            const preview = String(body.text || '').replace(/\s+/g, ' ').trim();
            await touchSaveActivity(root, {
                saveId,
                worldBook: saveCfgForTouch.worldBook,
                lastPreview: preview ? preview.slice(0, 70) : undefined,
            }).catch(() => { });
        }
        for await (const ev of run.subscribe(0)) {
            if (ev.type === 'done' && saveCfgForTouch.worldBook) {
                await touchSaveActivity(root, {
                    saveId,
                    worldBook: saveCfgForTouch.worldBook,
                    lastTurn: typeof ev.payload?.turn === 'number' ? ev.payload.turn : undefined,
                    lastPreview: String(ev.payload?.text || '').replace(/\s+/g, ' ').trim().slice(0, 70),
                }).catch(() => { });
            }
            if (res.writableEnded)
                break;
            res.write(`${JSON.stringify(ev)}\n`);
        }
        if (!res.writableEnded)
            res.end();
    });
    // 11. 面板开关配置读写（档位 / 设计师 / 插画模式 / 场外推进 / 场外写手）
    router.get('/saves/:saveId/panel', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
            const panel = await readJsonSafe(path.join(saveDir, '面板.json'), {
                tier: 1,
                words: 0,
                插画: '关',
                张数: 1,
                设计师: '开',
                推进: '开',
                场外: '开',
            });
            res.json({ ok: true, panel });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/saves/:saveId/panel', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
            const panelPath = path.join(saveDir, '面板.json');
            const prev = await readJsonSafe(panelPath, {
                tier: 1,
                words: 0,
                插画: '关',
                张数: 1,
                设计师: '开',
                推进: '开',
                场外: '开',
            });
            const next = { ...prev, ...(req.body || {}) };
            await writeJsonAtomic(panelPath, next);
            res.json({ ok: true, panel: next });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 12. 智能导入 PNG 角色卡：叙忆原生 PNG 100% 无损还原，传统 ST PNG 精准拆包（base64 上传）
    router.post('/worlds/import-st-png', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const b64 = String(req.body?.pngBase64 || '').replace(/^data:image\/[^;]+;base64,/i, '').trim();
            if (!b64) {
                res.status(400).json({ ok: false, message: '请提供 PNG 图片的 base64 数据' });
                return;
            }
            const buf = Buffer.from(b64, 'base64');
            const worldsRoot = path.join(root, 'worlds');
            const result = await importPngBufferSmart(buf, worldsRoot, req.body?.worldName ? String(req.body.worldName) : undefined);
            res.json({ ok: true, ...result });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // ============================================================================
    // 13. 正则美化与叙忆用户脚本管理接口（完全开放 ST 正则能力 + 叙忆专属脚本位置）
    // ============================================================================
    // 13a. 获取当前生效的全部正则列表（ST 全局 + 叙忆自建 + 当前预设 + 当前卡局部）
    router.get('/extensions/regex', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const presetName = String(req.query.preset || '');
            const worldName = String(req.query.world || '');
            const preset = presetName ? await loadStPresetByName(stReq, presetName) : undefined;
            const worldDir = worldName ? path.join(root, 'worlds', sanitizeSegment(worldName, 60)) : undefined;
            const scripts = await collectManagedRegexScripts({
                userRoot: root,
                userDirs: stReq.user?.directories,
                preset,
                presetName: presetName || undefined,
                worldDir,
                worldName: worldName || undefined,
            });
            res.json({ ok: true, scripts });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 13b. 无损开关任意来源的正则（ST 原配置文件零改动）
    router.put('/extensions/regex/override', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const source = String(req.body?.source || '');
            const id = String(req.body?.id || '');
            if (!source || !id) {
                res.status(400).json({ ok: false, message: '缺少 source 或 id' });
                return;
            }
            const enabled = req.body?.enabled === null ? null : Boolean(req.body?.enabled);
            const overrides = await setRegexOverride(root, source, id, enabled);
            res.json({ ok: true, overrides });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 13c. 新建或批量导入 ST 格式正则 JSON 到叙忆自建正则库
    router.post('/extensions/regex/custom', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const payload = req.body?.scripts ?? req.body;
            const result = await addOrImportCustomRegex(root, payload);
            if (result.added.length === 0) {
                res.status(400).json({ ok: false, message: '未识别到有效的 ST 正则对象（必须包含 findRegex）' });
                return;
            }
            res.json({ ok: true, ...result });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.put('/extensions/regex/custom/:id', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const updated = await updateCustomRegex(root, String(req.params.id || ''), req.body || {});
            if (!updated) {
                res.status(404).json({ ok: false, message: '未找到该自建正则或格式无效' });
                return;
            }
            res.json({ ok: true, script: updated });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.delete('/extensions/regex/custom/:id', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const deleted = await deleteCustomRegex(root, String(req.params.id || ''));
            res.json({ ok: true, deleted });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 13d. 正则实时演练测试盒（0 消耗）
    router.post('/extensions/regex/test', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const presetName = String(req.body?.preset || '');
            const worldName = String(req.body?.world || '');
            const preset = presetName ? await loadStPresetByName(stReq, presetName) : undefined;
            const worldDir = worldName ? path.join(root, 'worlds', sanitizeSegment(worldName, 60)) : undefined;
            const scripts = await collectManagedRegexScripts({
                userRoot: root,
                userDirs: stReq.user?.directories,
                preset,
                presetName: presetName || undefined,
                worldDir,
                worldName: worldName || undefined,
            });
            const result = runRegexScripts(String(req.body?.text || ''), scripts, {
                placement: Number(req.body?.placement || REGEX_PLACEMENT.AI_OUTPUT),
                depth: Number(req.body?.depth ?? 0),
                user: String(req.body?.user || '玩家'),
                char: String(req.body?.char || '角色'),
                mode: req.body?.mode === 'prompt' ? 'prompt' : 'display',
            });
            res.json({ ok: true, ...result });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 13e. 叙忆用户脚本管理（全局脚本 + 当前卡自带脚本/面板透视）
    router.get('/extensions/scripts', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const scripts = await readUserScripts(root);
            const worldName = String(req.query.world || '');
            const presetName = String(req.query.preset || '');
            const preset = presetName ? await loadStPresetByName(stReq, presetName) : undefined;
            const legacyPresetScripts = extractLegacyPresetHelperScripts(preset);
            let cardScripts = [];
            if (worldName) {
                const worldDir = path.join(root, 'worlds', sanitizeSegment(worldName, 60));
                if (await exists(worldDir)) {
                    const cards = await scanWorldCardFiles(worldDir);
                    const varCard = cards.find((c) => c.type === '变量');
                    if (varCard) {
                        const schema = parseVarDecl(await readTextSafe(path.join(worldDir, varCard.relPath)));
                        for (const p of schema.panels || []) {
                            cardScripts.push({
                                name: p.name || '状态栏面板',
                                kind: `卡面板（${p.spot || '正文尾'}）`,
                                detail: [p.htmlFile, p.cssFile, p.jsFile].filter(Boolean).join(' · ') || '内联声明',
                            });
                        }
                    }
                    const cardMeta = await readCardMeta(worldDir);
                    if (Array.isArray(cardMeta['正文样式']) && cardMeta['正文样式'].length > 0) {
                        cardScripts.push({
                            name: '正文样式规则',
                            kind: '卡内置行规则',
                            detail: `${cardMeta['正文样式'].length} 条（气泡 / 标记 / 信号切变量）`,
                        });
                    }
                }
            }
            res.json({ ok: true, scripts, cardScripts, legacyPresetScripts });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/extensions/scripts', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const result = await createOrImportUserScripts(root, req.body?.scripts ?? req.body);
            if (result.added.length === 0) {
                res.status(400).json({ ok: false, message: '请提供脚本名称或代码内容' });
                return;
            }
            res.json({ ok: true, ...result });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.put('/extensions/scripts/:id', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const updated = await updateUserScript(root, String(req.params.id || ''), req.body || {});
            if (!updated) {
                res.status(404).json({ ok: false, message: '未找到该脚本' });
                return;
            }
            res.json({ ok: true, script: updated });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.delete('/extensions/scripts/:id', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const deleted = await deleteUserScript(root, String(req.params.id || ''));
            res.json({ ok: true, deleted });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // ============================================================================
    // 14. 用户人设 / 我的身份卡管理（承接新酒馆逻辑 + 无损同步 ST 原版人设 + 局内随时换卡）
    // ============================================================================
    // 14a. 列出全部叙忆身份卡 + 默认身份卡 + 原版 ST 用户人设
    router.get('/personas', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const [{ roles, defaultRole }, stPersonas] = await Promise.all([
                listNarramemPersonas(root),
                listStNativePersonas(stReq.user?.directories),
            ]);
            res.json({ ok: true, roles, defaultRole, stPersonas });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 14b. 读取单张叙忆身份卡详情
    router.get('/personas/:name', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const card = await readNarramemPersona(root, decodeURIComponent(String(req.params.name || '')));
            if (!card) {
                res.status(404).json({ ok: false, message: '未找到该身份卡' });
                return;
            }
            res.json({ ok: true, role: card });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 14c. 新建或更新叙忆身份卡（支持改名与设为默认）
    router.post('/personas', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const body = req.body || {};
            const saved = await saveNarramemPersona(root, {
                name: String(body.name || ''),
                mode: body.mode === 'narrator' ? 'narrator' : 'character',
                summary: String(body.summary || ''),
                body: String(body.body || ''),
                overwrite: Boolean(body.overwrite),
                renameFrom: body.renameFrom ? String(body.renameFrom) : undefined,
                setDefault: Boolean(body.setDefault),
            });
            const { roles, defaultRole } = await listNarramemPersonas(root);
            res.json({ ok: true, role: saved, roles, defaultRole });
        }
        catch (err) {
            const status = err instanceof NarramemError ? err.status : 400;
            res.status(status).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 14d. 设为/取消默认身份卡
    router.post('/personas/default', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const defaultRole = await setDefaultPersonaName(root, String(req.body?.name || ''));
            const { roles } = await listNarramemPersonas(root);
            res.json({ ok: true, defaultRole, roles });
        }
        catch (err) {
            const status = err instanceof NarramemError ? err.status : 400;
            res.status(status).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 14e. 一键将原版 SillyTavern 用户人设导入为叙忆身份卡（不修改原版 settings.json）
    router.post('/personas/import-st', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const avatarKey = String(req.body?.avatarKey || '').trim();
            const stList = await listStNativePersonas(stReq.user?.directories);
            const hit = stList.find((x) => x.avatarKey === avatarKey);
            if (!hit) {
                res.status(404).json({ ok: false, message: '未找到对应的原版酒馆人设' });
                return;
            }
            const targetName = String(req.body?.name || hit.name || '酒馆人设').trim();
            const bodyText = hit.description || `名字：${hit.name}（从原版 SillyTavern 人设导入）`;
            const saved = await saveNarramemPersona(root, {
                name: targetName,
                mode: 'character',
                summary: hit.description ? hit.description.replace(/\s+/g, ' ').slice(0, 36) : '从原版酒馆导入',
                body: bodyText,
                overwrite: true,
                setDefault: Boolean(req.body?.setDefault),
            });
            const { roles, defaultRole } = await listNarramemPersonas(root);
            res.json({ ok: true, role: saved, roles, defaultRole });
        }
        catch (err) {
            const status = err instanceof NarramemError ? err.status : 400;
            res.status(status).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 14f. 删除指定叙忆身份卡
    router.delete('/personas/:name', async (req, res) => {
        try {
            const root = getUserNarramemRoot(req, opts.dataRoot);
            const deleted = await deleteNarramemPersona(root, decodeURIComponent(String(req.params.name || '')));
            const { roles, defaultRole } = await listNarramemPersonas(root);
            res.json({ ok: true, deleted, roles, defaultRole });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 14g. 读取/更新当前存档生效的独立人设快照（支持局内随时换卡或微调，下一轮立即生效）
    router.get('/saves/:saveId/persona', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
            if (!(await exists(saveDir))) {
                res.status(404).json({ ok: false, message: '存档不存在' });
                return;
            }
            const cfg = await readSaveConfig(saveDir);
            const persona = await resolveSaveUserPersona({
                saveDir,
                userNarramemRoot: root,
                userDirs: stReq.user?.directories,
                userRole: cfg.userRole,
                roleSource: cfg.roleSource,
            });
            res.json({ ok: true, persona });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.put('/saves/:saveId/persona', async (req, res) => {
        try {
            const stReq = req;
            const root = getUserNarramemRoot(stReq, opts.dataRoot);
            const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
            if (!(await exists(saveDir))) {
                res.status(404).json({ ok: false, message: '存档不存在' });
                return;
            }
            const cfg = await readSaveConfig(saveDir);
            const body = req.body || {};
            const nextRole = String(body.userRole || cfg.userRole || '玩家').trim();
            const saved = await writeSaveUserPersona(saveDir, {
                userRole: nextRole,
                mode: body.mode === 'narrator' ? 'narrator' : 'character',
                summary: String(body.summary || ''),
                body: String(body.body || ''),
                source: String(body.source || ''),
            });
            res.json({ ok: true, persona: saved });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
}
//# sourceMappingURL=runtime-routes.js.map