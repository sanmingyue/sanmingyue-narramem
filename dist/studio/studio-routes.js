import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeVars, parseVarDecl } from '@narramem/vars-core';
import { getUserNarramemRoot, sanitizeSegment } from '../kernel/paths.js';
import { ensureDir, exists, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { auditWorldCard, checkCardFile } from './card-auditor.js';
import { archiveAndClearStudioChat, CardWriteSession, readStudioChatHistory, undoStudioChanges, } from './card-writer-store.js';
import { runStudioCodingAgentTurn } from './coding-agent.js';
import { BUILTIN_GUIDES } from './guides.js';
import { applyLegacyBasics, applyLegacyLorebook, applyLegacyRegexToCard, cleanupLegacyPending, inspectLegacyCard, saveLegacyStageState, } from './legacy-inspector.js';
import { importFromStLibraryFile, syncWorldToStLibrary } from './st-library-sync.js';
import { exportWorldToStPng } from './st-png-exporter.js';
import { applyStudioProposals, createTemplateFile, listFileVersions, restoreFileVersion, runStudioStep, STUDIO_STEPS_META, } from './step-writer.js';
import { runStudioChatTurn } from './write-card-agent.js';
export function registerStudioRoutes(router, opts = {}) {
    function resolveWorld(req) {
        const stReq = req;
        const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
        const rawWorld = String(req.params.world || req.body?.worldName || '').trim();
        const worldName = rawWorld && rawWorld !== '_draft' ? sanitizeSegment(rawWorld, 60) : '';
        const worldDir = worldName ? path.join(userRoot, 'worlds', worldName) : '';
        return { stReq, userRoot, worldName, worldDir };
    }
    // 1. 内置脱敏写卡教程库 + 元数据
    router.get('/studio/guides', (_req, res) => {
        res.json({ ok: true, guides: BUILTIN_GUIDES, steps: STUDIO_STEPS_META });
    });
    // 2. 新建空白角色卡（并尝试同步进原生酒馆卡库）
    router.post('/studio/worlds/create', async (req, res) => {
        try {
            const { stReq, worldName, worldDir } = resolveWorld(req);
            if (!worldName) {
                res.status(400).json({ ok: false, message: '请输入角色卡名称' });
                return;
            }
            await ensureDir(worldDir);
            await writeJsonAtomic(path.join(worldDir, '_卡片信息.json'), {
                更新: new Date().toISOString().slice(0, 10),
                简介: String(req.body?.summary || `${worldName} — 叙忆原生角色卡`),
                标签: ['叙忆'],
                世界书: '程序挑',
            });
            const stSync = await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => ({
                synced: false,
                fileName: '',
            }));
            res.json({ ok: true, worldName, stSynced: stSync.synced, stFileName: stSync.fileName });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 2b. 直接从原生 SillyTavern 角色卡库一键导入（叙忆卡无损展开 / 传统老卡拆包进伪 IDE）
    router.post('/studio/worlds/import-st-character', async (req, res) => {
        try {
            const stReq = req;
            const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
            const fileName = String(req.body?.fileName || '').trim();
            if (!fileName) {
                res.status(400).json({ ok: false, message: '请指定要导入的酒馆角色卡文件名' });
                return;
            }
            const worldsRoot = path.join(userRoot, 'worlds');
            const result = await importFromStLibraryFile(fileName, stReq.user?.directories, worldsRoot, req.body?.worldName ? String(req.body.worldName) : undefined);
            res.json({ ok: true, ...result });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 2c. 手动同步叙忆卡到原生 SillyTavern 角色卡库（写入标准 PNG + 金色「叙忆」标签）
    router.post('/studio/worlds/:world/sync-st', async (req, res) => {
        try {
            const { stReq, worldName, worldDir } = resolveWorld(req);
            if (!worldName) {
                res.status(400).json({ ok: false, message: '请指定角色卡名称' });
                return;
            }
            const result = await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories);
            if (!result.synced) {
                res.status(400).json({ ok: false, message: result.reason || '同步失败' });
                return;
            }
            res.json({ ok: true, ...result });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 3. 文件树、读/写/删、快速模板新建、历史版本
    router.get('/studio/worlds/:world/files', async (req, res) => {
        try {
            const { worldDir } = resolveWorld(req);
            if (!worldDir) {
                res.json({ ok: true, files: [] });
                return;
            }
            const session = new CardWriteSession(worldDir);
            const files = await session.listFiles();
            res.json({ ok: true, files });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.get('/studio/worlds/:world/file', async (req, res) => {
        try {
            const { worldDir } = resolveWorld(req);
            const rel = String(req.query.path || '');
            const session = new CardWriteSession(worldDir);
            const data = await session.readFileForEdit(rel);
            res.json({ ok: true, ...data });
        }
        catch (err) {
            res.status(404).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.put('/studio/worlds/:world/file', async (req, res) => {
        try {
            const { stReq, worldName, worldDir } = resolveWorld(req);
            const rel = String(req.body?.path || '');
            const content = String(req.body?.content ?? '');
            const issues = await checkCardFile(worldDir, rel, content);
            const session = new CardWriteSession(worldDir);
            const saved = await session.writeFileGuarded(rel, content, { skipReadLock: true });
            const stSync = await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => ({
                synced: false,
                fileName: '',
            }));
            res.json({ ok: true, ...saved, issues, stSynced: stSync.synced, stFileName: stSync.fileName });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.delete('/studio/worlds/:world/file', async (req, res) => {
        try {
            const { stReq, worldName, worldDir } = resolveWorld(req);
            const rel = String(req.query.path || req.body?.path || '');
            const session = new CardWriteSession(worldDir);
            await session.readFileForEdit(rel);
            await session.deleteFileGuarded(rel);
            await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => { });
            res.json({ ok: true, deleted: rel });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/studio/worlds/:world/template', async (req, res) => {
        try {
            const { stReq, worldName, worldDir } = resolveWorld(req);
            const templateType = req.body?.templateType;
            const name = req.body?.name ? String(req.body.name) : undefined;
            const out = await createTemplateFile(worldDir, templateType, name);
            await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => { });
            res.json({ ok: true, ...out });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.get('/studio/worlds/:world/versions', async (req, res) => {
        try {
            const { worldDir } = resolveWorld(req);
            const rel = String(req.query.path || '');
            const versions = await listFileVersions(worldDir, rel);
            res.json({ ok: true, versions });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/studio/worlds/:world/versions/restore', async (req, res) => {
        try {
            const { stReq, userRoot, worldName, worldDir } = resolveWorld(req);
            const rel = String(req.body?.path || '');
            const versionId = String(req.body?.versionId || '');
            const out = await restoreFileVersion(userRoot, worldName, rel, versionId);
            await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => { });
            res.json({ ok: true, ...out });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 实时解析 变量.md，供可视化编辑器当场预览单尾状态栏效果
    router.post('/studio/parse-vars', (req, res) => {
        try {
            const raw = String(req.body?.content || '');
            const schema = parseVarDecl(raw);
            const initialValues = normalizeVars(schema, {});
            res.json({
                ok: true,
                schema: { groups: schema.groups, rules: schema.rules, panels: schema.panels },
                values: initialValues,
            });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 4. 全量语义体检
    router.get('/studio/worlds/:world/audit', async (req, res) => {
        try {
            const { worldName, worldDir } = resolveWorld(req);
            if (!worldName) {
                res.json({ ok: true, report: null });
                return;
            }
            const report = await auditWorldCard(worldDir, worldName);
            res.json({ ok: true, report });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 4b. 保留单步定向接口向后兼容
    router.post('/studio/worlds/:world/step', async (req, res) => {
        try {
            const { stReq, userRoot, worldName, worldDir } = resolveWorld(req);
            const stepKind = String(req.body?.stepKind || 'outline');
            const prompt = String(req.body?.prompt || '');
            const confirmBeforeWrite = Boolean(req.body?.confirmBeforeWrite);
            const result = await runStudioStep({
                userNarramemRoot: userRoot,
                userDirs: stReq.user?.directories,
                worldName,
                stepKind,
                prompt,
                confirmBeforeWrite,
            });
            if (!confirmBeforeWrite) {
                await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => { });
            }
            res.json({ ok: true, ...result });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 4c. 确认落盘暂存的 Diff 提案（含删除支持 + 自动同步原生酒馆卡库）
    router.post('/studio/worlds/:world/apply-proposals', async (req, res) => {
        try {
            const { stReq, userRoot, worldName, worldDir } = resolveWorld(req);
            const items = Array.isArray(req.body?.items) ? req.body.items : [];
            if (items.length === 0) {
                res.status(400).json({ ok: false, message: '没有待保存的文件草案' });
                return;
            }
            const toWrite = items.filter((x) => !x.isDelete);
            const toDelete = items.filter((x) => x.isDelete);
            let result = { applied: [], turnId: 0, audit: null };
            if (toWrite.length > 0) {
                result = await applyStudioProposals(userRoot, worldName, toWrite.map((x) => ({ path: String(x.path || ''), content: String(x.content ?? x.newContent ?? '') })));
            }
            if (toDelete.length > 0) {
                const session = new CardWriteSession(worldDir);
                for (const d of toDelete) {
                    const rel = String(d.path || '');
                    await session.readFileForEdit(rel).catch(() => { });
                    await session.deleteFileGuarded(rel).catch(() => { });
                    result.applied.push(rel);
                }
                result.audit = await auditWorldCard(worldDir, worldName);
            }
            const stSync = await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => ({
                synced: false,
                fileName: '',
            }));
            res.json({ ok: true, ...result, stSynced: stSync.synced, stFileName: stSync.fileName });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 5. 伪 IDE 双模对话写卡（支持未选卡先自由聊，以及 Agent 模式 / 按次兼容模式无缝切换）
    async function handleGetChat(req, res) {
        try {
            const { userRoot, worldName } = resolveWorld(req);
            const history = await readStudioChatHistory(userRoot, worldName || '_draft');
            res.json({ ok: true, history });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    }
    async function handleDeleteChat(req, res) {
        try {
            const { userRoot, worldName } = resolveWorld(req);
            const out = await archiveAndClearStudioChat(userRoot, worldName || '_draft');
            res.json({ ok: true, ...out });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    }
    async function handlePostChat(req, res) {
        const { stReq, userRoot, worldName } = resolveWorld(req);
        const message = String(req.body?.message || '').trim();
        if (!message) {
            res.status(400).json({ ok: false, message: '请输入写卡想法或修改需求' });
            return;
        }
        const mode = req.body?.mode === 'pseudo' ? 'pseudo' : 'agent';
        const confirmBeforeWrite = Boolean(req.body?.confirmBeforeWrite);
        const freshContext = Boolean(req.body?.freshContext);
        const presetShellName = req.body?.presetShellName ? String(req.body.presetShellName) : undefined;
        const watchingFile = req.body?.watchingFile ? String(req.body.watchingFile) : undefined;
        const selectedText = req.body?.selectedText ? String(req.body.selectedText) : undefined;
        const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : undefined;
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        const ac = new AbortController();
        res.on('close', () => {
            if (!res.writableEnded)
                ac.abort();
        });
        try {
            const stream = mode === 'agent'
                ? runStudioCodingAgentTurn({
                    userNarramemRoot: userRoot,
                    userDirs: stReq.user?.directories,
                    worldName,
                    userMessage: message,
                    watchingFile,
                    selectedText,
                    attachments,
                    confirmBeforeWrite,
                    freshContext,
                    signal: ac.signal,
                })
                : runStudioChatTurn({
                    userNarramemRoot: userRoot,
                    userDirs: stReq.user?.directories,
                    worldName,
                    userMessage: message,
                    watchingFile,
                    selectedText,
                    attachments,
                    confirmBeforeWrite,
                    freshContext,
                    presetShellName,
                    signal: ac.signal,
                });
            for await (const ev of stream) {
                if (res.writableEnded)
                    break;
                res.write(`${JSON.stringify(ev)}\n`);
            }
        }
        catch (err) {
            if (!res.writableEnded) {
                res.write(`${JSON.stringify({ type: 'error', message: err?.message || String(err) })}\n`);
            }
        }
        finally {
            if (!res.writableEnded)
                res.end();
        }
    }
    router.get('/studio/chat', handleGetChat);
    router.delete('/studio/chat', handleDeleteChat);
    router.post('/studio/chat', handlePostChat);
    router.get('/studio/worlds/:world/chat', handleGetChat);
    router.delete('/studio/worlds/:world/chat', handleDeleteChat);
    router.post('/studio/worlds/:world/chat', handlePostChat);
    // 5b. ST 老卡可视化分步移植接口（0-Token 拆解分析、勾选直转世界书/正则、保存进度与收尾清理）
    router.get('/studio/worlds/:world/legacy-plan', async (req, res) => {
        try {
            const { worldName, worldDir } = resolveWorld(req);
            if (!worldDir) {
                res.json({ ok: true, plan: null });
                return;
            }
            const plan = await inspectLegacyCard(worldDir, worldName);
            res.json({ ok: true, plan });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/studio/worlds/:world/legacy/apply-basics', async (req, res) => {
        try {
            const { stReq, worldName, worldDir } = resolveWorld(req);
            const out = await applyLegacyBasics(worldDir, worldName, {
                writeScenario: req.body?.writeScenario !== false,
                writeCharacter: req.body?.writeCharacter !== false,
                openingIndices: Array.isArray(req.body?.openingIndices) ? req.body.openingIndices.map(Number) : undefined,
            });
            await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => { });
            const plan = await inspectLegacyCard(worldDir, worldName);
            res.json({ ok: true, ...out, plan });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/studio/worlds/:world/legacy/apply-lorebook', async (req, res) => {
        try {
            const { stReq, worldName, worldDir } = resolveWorld(req);
            const indices = Array.isArray(req.body?.indices) ? req.body.indices.map(Number) : [];
            if (indices.length === 0) {
                res.status(400).json({ ok: false, message: '请先勾选至少一条世界书条目' });
                return;
            }
            const mode = ['auto', 'world', 'lore', 'character'].includes(String(req.body?.mode))
                ? String(req.body.mode)
                : 'auto';
            const out = await applyLegacyLorebook(worldDir, { indices, mode });
            await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => { });
            const plan = await inspectLegacyCard(worldDir, worldName);
            res.json({ ok: true, ...out, plan });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/studio/worlds/:world/legacy/apply-regex', async (req, res) => {
        try {
            const { stReq, worldName, worldDir } = resolveWorld(req);
            const regexIndices = Array.isArray(req.body?.regexIndices) ? req.body.regexIndices.map(Number) : [];
            if (regexIndices.length === 0) {
                res.status(400).json({ ok: false, message: '请先勾选至少一条卡内正则' });
                return;
            }
            const out = await applyLegacyRegexToCard(worldDir, regexIndices);
            await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => { });
            const plan = await inspectLegacyCard(worldDir, worldName);
            res.json({ ok: true, ...out, plan });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/studio/worlds/:world/legacy/stage-state', async (req, res) => {
        try {
            const { worldName, worldDir } = resolveWorld(req);
            const progress = await saveLegacyStageState(worldDir, {
                skippedStages: req.body?.skippedStages,
                completedStages: req.body?.completedStages,
            });
            const plan = await inspectLegacyCard(worldDir, worldName);
            res.json({ ok: true, progress, plan });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    router.post('/studio/worlds/:world/legacy/cleanup', async (req, res) => {
        try {
            const { stReq, worldName, worldDir } = resolveWorld(req);
            const out = await cleanupLegacyPending(worldDir, {
                removeRawJson: Boolean(req.body?.removeRawJson),
            });
            await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => { });
            const plan = await inspectLegacyCard(worldDir, worldName);
            res.json({ ok: true, ...out, plan });
        }
        catch (err) {
            res.status(400).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 6. 按轮撤回写卡改动
    router.post('/studio/worlds/:world/undo', async (req, res) => {
        try {
            const { stReq, userRoot, worldName, worldDir } = resolveWorld(req);
            const turnId = req.body?.turnId !== undefined ? Number(req.body.turnId) : undefined;
            const result = await undoStudioChanges(userRoot, worldName, worldDir, turnId);
            await syncWorldToStLibrary(worldDir, worldName, stReq.user?.directories).catch(() => { });
            res.json({ ok: true, ...result });
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 7. 反向导出兼容 SillyTavern V2/V3 且内嵌无损叙忆全文件包的标准 PNG 卡片
    router.get('/studio/worlds/:world/export-png', async (req, res) => {
        try {
            const { worldName, worldDir } = resolveWorld(req);
            const png = await exportWorldToStPng(worldDir, worldName);
            res.setHeader('Content-Type', 'image/png');
            res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(worldName)}.png"`);
            res.send(png);
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
    // 8. 一键导出本地 IDE 写卡 Skill（SKILL.md），玩家放进 Antigravity / Claude Code / Cursor / Codex 即可本地写卡
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    router.get('/studio/export-skill', async (_req, res) => {
        try {
            const candidates = [
                path.resolve(moduleDir, '../../skill/narramem-card-authoring/SKILL.md'),
                path.resolve(moduleDir, '../../../skill/narramem-card-authoring/SKILL.md'),
            ];
            let content = '';
            for (const c of candidates) {
                if (await exists(c)) {
                    content = await fs.readFile(c, 'utf8');
                    break;
                }
            }
            if (!content) {
                content = BUILTIN_GUIDES.map((g) => `# ${g.title}\n\n${g.content}`).join('\n\n---\n\n');
            }
            res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
            res.setHeader('Content-Disposition', 'attachment; filename="narramem-card-authoring-SKILL.md"');
            res.send(content);
        }
        catch (err) {
            res.status(500).json({ ok: false, message: err?.message || String(err) });
        }
    });
}
//# sourceMappingURL=studio-routes.js.map