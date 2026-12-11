/**
 * 叙忆（Narramem）写卡沙箱工具内核（真 Coding Agent 与按次伪 Agent 共用此唯一真相层）
 * - 严格路径沙箱锁死在 `worlds/<卡名>/` 内；
 * - 写前必读 SHA-256 哈希锁防覆写作者手改；
 * - 写前实时 `checkCardFile` 拦截硬错并返回精准修法供 AI 当场自修；
 * - 支持 `confirmBeforeWrite` 写前确认（暂存红绿 Diff 草案，且同轮内读写保持虚拟一致）与直写自动快照双态；
 * - 支持不选卡先大白话聊想法，再由 AI 调用 `createCard` 自动建卡。
 */
import path from 'node:path';
import { sanitizeSegment } from '../kernel/paths.js';
import { ensureDir, exists, readJsonSafe, readTextSafe, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { auditWorldCard, checkCardFile } from './card-auditor.js';
import { CardWriteSession, resolveCardWritablePath, sha256Text } from './card-writer-store.js';
import { BUILTIN_GUIDES, getGuideByName } from './guides.js';
import { syncWorldToStLibrary } from './st-library-sync.js';
export class StudioToolbox {
    userNarramemRoot;
    confirmBeforeWrite;
    userDirs;
    worldName;
    session = null;
    staged = new Map();
    virtualHashes = new Map();
    changedFiles = [];
    actions = [];
    createdWorldName = '';
    constructor(userNarramemRoot, initialWorldName, confirmBeforeWrite, userDirs) {
        this.userNarramemRoot = userNarramemRoot;
        this.confirmBeforeWrite = confirmBeforeWrite;
        this.userDirs = userDirs;
        this.worldName = initialWorldName ? sanitizeSegment(initialWorldName, 60) : '';
        if (this.worldName) {
            this.session = new CardWriteSession(this.worldDir);
        }
    }
    get worldDir() {
        return this.worldName ? path.join(this.userNarramemRoot, 'worlds', this.worldName) : '';
    }
    get hasWorld() {
        return Boolean(this.worldName && this.session);
    }
    get newlyCreatedWorld() {
        return this.createdWorldName;
    }
    getSession() {
        return this.session;
    }
    ensureWorldReady() {
        if (!this.worldName || !this.session) {
            return '当前尚未选定角色卡。如果作者已经确定方向，请先调用建卡工具（create_card / 《建卡:卡名|简介》）创建新卡，或询问作者想建什么卡名。';
        }
        return null;
    }
    recordChanged(relPath) {
        if (!this.changedFiles.includes(relPath))
            this.changedFiles.push(relPath);
    }
    async readVirtualContent(normRel) {
        const staged = this.staged.get(normRel);
        if (staged) {
            if (staged.isDelete)
                return { existed: false, content: '' };
            return { existed: true, content: staged.newContent };
        }
        if (!this.worldDir)
            return { existed: false, content: '' };
        const abs = path.resolve(this.worldDir, normRel);
        const root = path.resolve(this.worldDir);
        if (!abs.startsWith(root + path.sep) || !(await exists(abs))) {
            return { existed: false, content: '' };
        }
        return { existed: true, content: await readTextSafe(abs) };
    }
    async createCard(rawName, summary = '') {
        const clean = sanitizeSegment(String(rawName || '').trim(), 50);
        if (!clean) {
            return { ok: false, message: '卡名不能为空（仅支持中英文、数字、下划线与短横线）' };
        }
        const dir = path.join(this.userNarramemRoot, 'worlds', clean);
        const existed = await exists(dir);
        await ensureDir(dir);
        if (!existed || !(await exists(path.join(dir, '_卡片信息.json')))) {
            await writeJsonAtomic(path.join(dir, '_卡片信息.json'), {
                更新: new Date().toISOString().slice(0, 10),
                简介: String(summary || `${clean} — 叙忆原生角色卡`).trim().slice(0, 220),
                标签: ['叙忆'],
                世界书: '程序挑',
            });
        }
        this.worldName = clean;
        this.session = new CardWriteSession(dir);
        this.createdWorldName = clean;
        return {
            ok: true,
            worldName: clean,
            message: existed ? `已切换到已有角色卡「${clean}」` : `已新建角色卡「${clean}」，现在可以直接写入文件。`,
        };
    }
    readGuide(name) {
        const g = getGuideByName(name);
        if (!g) {
            return {
                ok: false,
                message: `未找到教程「${name}」。可选教程：${BUILTIN_GUIDES.map((x) => x.id).join(' / ')}`,
            };
        }
        return {
            ok: true,
            title: g.id,
            message: `<教程 名="${g.id}" 标题="${g.title}">\n${g.content}\n</教程>`,
        };
    }
    async listFiles() {
        const guard = this.ensureWorldReady();
        if (guard)
            return { ok: false, message: guard, count: 0 };
        const diskFiles = await this.session.listFiles();
        const merged = new Map();
        for (const f of diskFiles) {
            merged.set(f.path, { ...f });
        }
        for (const [rel, prop] of this.staged.entries()) {
            if (prop.isDelete) {
                merged.delete(rel);
            }
            else {
                merged.set(rel, {
                    path: rel,
                    size: Buffer.byteLength(prop.newContent, 'utf8'),
                    isPending: rel.startsWith('_待转化/'),
                    staged: prop.isNew ? '待确认新建' : '待确认修改',
                });
            }
        }
        const rows = Array.from(merged.values()).sort((a, b) => a.path.localeCompare(b.path));
        if (rows.length === 0) {
            return { ok: true, count: 0, message: `当前角色卡「${this.worldName}」还没有文件。` };
        }
        const lines = rows.map((f) => `- ${f.path} (${f.size}B${f.isPending ? ' · 老卡待转化' : ''}${f.staged ? ` · ${f.staged}` : ''})`);
        return { ok: true, count: rows.length, message: lines.join('\n') };
    }
    async readFile(relPath, offset = 0, limit = 24000) {
        const guard = this.ensureWorldReady();
        if (guard)
            return { ok: false, message: guard };
        const norm = String(relPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
        if (!norm || norm.includes('..'))
            return { ok: false, message: `非法路径：${relPath}` };
        const staged = this.staged.get(norm);
        let content;
        if (staged) {
            if (staged.isDelete)
                return { ok: false, message: `文件「${norm}」已在本轮标记删除` };
            content = staged.newContent;
            this.virtualHashes.set(norm, sha256Text(content));
        }
        else {
            try {
                const res = await this.session.readFileForEdit(norm);
                content = res.content;
                this.virtualHashes.set(res.path, res.hash);
            }
            catch (err) {
                return { ok: false, message: err?.message || `文件不存在：${norm}` };
            }
        }
        const start = Math.max(0, Math.floor(Number(offset) || 0));
        const maxLen = Math.min(24000, Math.max(500, Math.floor(Number(limit) || 24000)));
        const slice = content.slice(start, start + maxLen);
        const more = start + maxLen < content.length ? `\n（未读完，下一段请设 offset=${start + maxLen}）` : '';
        return {
            ok: true,
            path: norm,
            message: `<文件 名="${norm}" 总字数="${content.length}" 从="${start}">\n${slice}\n</文件>${more}`,
        };
    }
    async searchFiles(query) {
        const guard = this.ensureWorldReady();
        if (guard)
            return { ok: false, hits: 0, message: guard };
        const q = String(query || '').trim();
        if (!q)
            return { ok: false, hits: 0, message: '搜索词不能为空' };
        const files = await this.session.listFiles();
        const hits = [];
        for (const f of files) {
            if (f.path.endsWith('.json') && f.size > 150_000)
                continue;
            const v = await this.readVirtualContent(f.path);
            if (!v.existed)
                continue;
            const lines = v.content.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].toLowerCase().includes(q.toLowerCase())) {
                    hits.push(`${f.path}:${i + 1}: ${lines[i].trim().slice(0, 150)}`);
                    if (hits.length >= 30) {
                        return { ok: true, hits: hits.length, message: hits.join('\n') };
                    }
                }
            }
        }
        return {
            ok: true,
            hits: hits.length,
            message: hits.length > 0 ? hits.join('\n') : `全卡未搜到包含「${q}」的内容`,
        };
    }
    /**
     * 精准读取旧 ST 导入的 `_原卡.json`：
     * - 不传 query 返回结构摘要（原卡名、角色主字段、世界书条目标题列表与 MVU/EJS/正则特征），避免几 MB 撑爆上下文；
     * - 传入 query 按条目标题、主字段名或全文关键词精准抠出对应原文段落。
     */
    async readLegacyCard(query = '') {
        const guard = this.ensureWorldReady();
        if (guard)
            return { ok: false, message: guard };
        const rawPath = path.join(this.worldDir, '_原卡.json');
        if (!(await exists(rawPath))) {
            return { ok: false, message: '当前角色卡没有 _原卡.json（不是从传统酒馆 PNG 导入的卡）' };
        }
        const rawText = await readTextSafe(rawPath);
        let data = null;
        try {
            const parsed = JSON.parse(rawText);
            data = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
        }
        catch {
            data = null;
        }
        const q = String(query || '').trim();
        if (!q && data) {
            const entries = Array.isArray(data.character_book?.entries) ? data.character_book.entries : [];
            const fields = ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt'].filter((k) => String(data[k] || '').trim().length > 0);
            const titles = entries
                .map((e, i) => {
                const title = String(e?.comment || (Array.isArray(e?.keys) ? e.keys.join('|') : '') || `条目${i + 1}`).trim();
                const flag = e?.constant ? '常驻' : e?.enabled === false ? '关' : '关键词';
                return `${i + 1}. [${flag}] ${title.slice(0, 42)} (${String(e?.content || '').length}字)`;
            })
                .slice(0, 60);
            const regexCount = Array.isArray(data.extensions?.regex_scripts) ? data.extensions.regex_scripts.length : 0;
            return {
                ok: true,
                message: [
                    `原卡名：${data.name || '未知'}`,
                    `可用角色主字段：${fields.join('、') || '无'}（传 query="主字段" 或具体字段名可读取）`,
                    `卡内正则脚本：${regexCount} 条`,
                    `世界书条目共 ${entries.length} 条：`,
                    titles.join('\n') || '（无条目）',
                    entries.length > 60 ? `…其余 ${entries.length - 60} 条可用具体关键词检索` : '',
                ]
                    .filter(Boolean)
                    .join('\n'),
            };
        }
        if (data) {
            // 1. 匹配主字段
            if (q === '主字段' || q === '角色' || q === 'main') {
                const blocks = [];
                for (const k of ['name', 'description', 'personality', 'scenario', 'first_mes', 'alternate_greetings']) {
                    const v = data[k];
                    if (typeof v === 'string' && v.trim()) {
                        blocks.push(`【${k}】\n${v.slice(0, 5000)}`);
                    }
                    else if (Array.isArray(v) && v.length > 0) {
                        blocks.push(`【${k}】(${v.length}条)\n${v.map((x, i) => `--- #${i + 1} ---\n${String(x).slice(0, 2000)}`).join('\n')}`);
                    }
                }
                return { ok: true, message: blocks.join('\n\n').slice(0, 18000) || '主字段为空' };
            }
            if (typeof data[q] === 'string' && data[q].trim()) {
                return { ok: true, message: `【${q}】\n${String(data[q]).slice(0, 16000)}` };
            }
            // 2. 匹配世界书条目
            const entries = Array.isArray(data.character_book?.entries) ? data.character_book.entries : [];
            const matched = entries.filter((e) => {
                const label = `${e?.comment || ''} ${Array.isArray(e?.keys) ? e.keys.join(' ') : ''}`.toLowerCase();
                return label.includes(q.toLowerCase());
            });
            if (matched.length > 0) {
                const out = matched
                    .slice(0, 6)
                    .map((e) => {
                    const name = e?.comment || (Array.isArray(e?.keys) ? e.keys.join('|') : '未命名');
                    return `【原卡条目：${name}】constant=${Boolean(e?.constant)} enabled=${e?.enabled !== false} keys=${JSON.stringify(e?.keys || [])}\n${String(e?.content || '').slice(0, 4000)}`;
                })
                    .join('\n\n');
                return { ok: true, message: out.slice(0, 18000) };
            }
        }
        // 3. 全文子串回退
        const idx = rawText.toLowerCase().indexOf(q.toLowerCase());
        if (idx < 0)
            return { ok: false, message: `在 _原卡.json 中未找到「${q}」` };
        return {
            ok: true,
            message: rawText.slice(Math.max(0, idx - 300), Math.min(rawText.length, idx + 3200)),
        };
    }
    async writeFile(relPath, content, opts = {}) {
        const guard = this.ensureWorldReady();
        if (guard)
            return { ok: false, message: guard };
        let normRel;
        try {
            normRel = resolveCardWritablePath(this.worldDir, relPath).normRel;
        }
        catch (err) {
            return { ok: false, message: err?.message || String(err) };
        }
        const prev = await this.readVirtualContent(normRel);
        if (prev.existed && !opts.skipReadLock) {
            const expected = this.virtualHashes.get(normRel);
            if (!expected) {
                return {
                    ok: false,
                    path: normRel,
                    message: `写前必读拦截：修改已有文件「${normRel}」前必须先读取它（read_file / 《读:${normRel}》），再写入更新。`,
                };
            }
            if (sha256Text(prev.content) !== expected) {
                return {
                    ok: false,
                    path: normRel,
                    message: `哈希冲突拦截：「${normRel}」在你读过之后发生了变化，请重新读取后再改。`,
                };
            }
        }
        // 实时硬校验：存在硬错立即打回并给出精准修法
        const issues = await checkCardFile(this.worldDir, normRel, content);
        const hardErrors = issues.filter((x) => x.level === 'error');
        if (hardErrors.length > 0) {
            return {
                ok: false,
                path: normRel,
                message: `「${normRel}」静态检查未通过，已拦截落盘，请只修复以下问题后重新提交：\n${hardErrors.map((e) => `- [${e.code}] ${e.message}`).join('\n')}`,
            };
        }
        const warnings = issues.filter((x) => x.level !== 'error');
        const warnText = warnings.length > 0 ? `\n提醒：\n${warnings.map((w) => `- ${w.message}`).join('\n')}` : '';
        if (this.confirmBeforeWrite) {
            const existingStaged = this.staged.get(normRel);
            const originalBefore = existingStaged ? existingStaged.beforeContent : prev.content;
            const isNew = existingStaged ? existingStaged.isNew : !prev.existed;
            this.staged.set(normRel, {
                path: normRel,
                beforeContent: originalBefore,
                newContent: content,
                isNew,
                issues: warnings.map((w) => ({ severity: w.level, message: w.message })),
            });
            this.virtualHashes.set(normRel, sha256Text(content));
            this.recordChanged(normRel);
            return {
                ok: true,
                path: normRel,
                pending: true,
                message: `已暂存待确认写入「${normRel}」（${content.length} 字，等待作者在 Diff 确认栏点保存）。${warnText}`,
            };
        }
        try {
            await this.session.writeFileGuarded(normRel, content, opts);
            this.virtualHashes.set(normRel, sha256Text(content));
            this.recordChanged(normRel);
            return {
                ok: true,
                path: normRel,
                pending: false,
                message: `已写入「${normRel}」（${content.length} 字）。${warnText}`,
            };
        }
        catch (err) {
            return { ok: false, path: normRel, message: err?.message || String(err) };
        }
    }
    async editFile(relPath, pairs) {
        const guard = this.ensureWorldReady();
        if (guard)
            return { ok: false, message: guard };
        let normRel;
        try {
            normRel = resolveCardWritablePath(this.worldDir, relPath).normRel;
        }
        catch (err) {
            return { ok: false, message: err?.message || String(err) };
        }
        const prev = await this.readVirtualContent(normRel);
        if (!prev.existed) {
            return { ok: false, path: normRel, message: `文件「${normRel}」不存在，请先新建。` };
        }
        if (!pairs || pairs.length === 0) {
            return { ok: false, path: normRel, message: '缺少要替换的原文与新文片段。' };
        }
        let next = prev.content;
        for (const pair of pairs) {
            if (!pair.oldText || !next.includes(pair.oldText)) {
                return {
                    ok: false,
                    path: normRel,
                    message: `未在「${normRel}」中找到要替换的精确片段（请先读文件核对原文空白与换行）。`,
                };
            }
            next = next.replace(pair.oldText, pair.newText);
        }
        // 已经读到并核对过原文，更新哈希并走统一写前校验与落盘/暂存
        this.virtualHashes.set(normRel, sha256Text(prev.content));
        if (!this.confirmBeforeWrite) {
            await this.session.readFileForEdit(normRel);
        }
        return this.writeFile(normRel, next, { skipReadLock: false });
    }
    async appendFile(relPath, addition) {
        const guard = this.ensureWorldReady();
        if (guard)
            return { ok: false, message: guard };
        let normRel;
        try {
            normRel = resolveCardWritablePath(this.worldDir, relPath).normRel;
        }
        catch (err) {
            return { ok: false, message: err?.message || String(err) };
        }
        const prev = await this.readVirtualContent(normRel);
        const next = prev.existed ? `${prev.content.trimEnd()}\n\n${addition.trim()}\n` : `${addition.trim()}\n`;
        if (prev.existed) {
            this.virtualHashes.set(normRel, sha256Text(prev.content));
            if (!this.confirmBeforeWrite) {
                await this.session.readFileForEdit(normRel);
            }
        }
        return this.writeFile(normRel, next, { skipReadLock: !prev.existed });
    }
    async deleteFile(relPath) {
        const guard = this.ensureWorldReady();
        if (guard)
            return { ok: false, message: guard };
        let normRel;
        try {
            normRel = resolveCardWritablePath(this.worldDir, relPath).normRel;
        }
        catch (err) {
            return { ok: false, message: err?.message || String(err) };
        }
        if (normRel === '_卡片信息.json') {
            return { ok: false, path: normRel, message: '_卡片信息.json 为系统元数据文件，禁止删除。' };
        }
        const prev = await this.readVirtualContent(normRel);
        if (!prev.existed)
            return { ok: false, path: normRel, message: `文件不存在：${normRel}` };
        if (!this.virtualHashes.get(normRel)) {
            return { ok: false, path: normRel, message: `删前必读拦截：删除「${normRel}」前必须先读取它。` };
        }
        if (this.confirmBeforeWrite) {
            this.staged.set(normRel, {
                path: normRel,
                beforeContent: prev.content,
                newContent: '',
                isNew: false,
                isDelete: true,
                issues: [],
            });
            this.virtualHashes.delete(normRel);
            this.recordChanged(normRel);
            return { ok: true, path: normRel, pending: true, message: `已暂存待确认删除「${normRel}」。` };
        }
        try {
            await this.session.deleteFileGuarded(normRel);
            this.virtualHashes.delete(normRel);
            this.recordChanged(normRel);
            return { ok: true, path: normRel, pending: false, message: `已删除「${normRel}」（已留历史备份）。` };
        }
        catch (err) {
            return { ok: false, path: normRel, message: err?.message || String(err) };
        }
    }
    async updateCardMeta(summary, tags) {
        const guard = this.ensureWorldReady();
        if (guard)
            return { ok: false, message: guard };
        const metaPath = path.join(this.worldDir, '_卡片信息.json');
        const cur = await readJsonSafe(metaPath, { 世界书: '程序挑' });
        const cleanSummary = String(summary || '').trim().slice(0, 240);
        if (cleanSummary)
            cur['简介'] = cleanSummary;
        if (Array.isArray(tags) && tags.length > 0) {
            cur['标签'] = Array.from(new Set(tags.map((t) => String(t).trim()).filter(Boolean)));
        }
        cur['更新'] = new Date().toISOString().slice(0, 10);
        const content = `${JSON.stringify(cur, null, 2)}\n`;
        if (this.confirmBeforeWrite) {
            const before = await readTextSafe(metaPath);
            this.staged.set('_卡片信息.json', {
                path: '_卡片信息.json',
                beforeContent: before,
                newContent: content,
                isNew: !before,
                issues: [],
            });
            this.recordChanged('_卡片信息.json');
            return { ok: true, message: `已暂存卡片简介更新：${cur['简介'] || ''}` };
        }
        await writeJsonAtomic(metaPath, cur);
        this.recordChanged('_卡片信息.json');
        return { ok: true, message: `已更新卡片简介：${cur['简介'] || ''}` };
    }
    async runAudit() {
        const guard = this.ensureWorldReady();
        if (guard) {
            return { ok: false, errorCount: 0, warningCount: 0, report: null, message: guard };
        }
        const report = await auditWorldCard(this.worldDir, this.worldName);
        // 若在写前确认模式，同时对暂存文件做单项检查
        const stagedIssues = [];
        for (const prop of this.staged.values()) {
            if (prop.isDelete)
                continue;
            const list = await checkCardFile(this.worldDir, prop.path, prop.newContent);
            for (const item of list) {
                stagedIssues.push({ file: prop.path, level: item.level, code: item.code, message: item.message });
            }
        }
        const allIssues = [...report.issues, ...stagedIssues];
        const errorCount = allIssues.filter((x) => x.level === 'error').length;
        const warningCount = allIssues.filter((x) => x.level !== 'error').length;
        const summaryText = allIssues.length === 0
            ? `全卡体检通过：0 处硬错误、0 条提醒！`
            : `全卡体检结果：硬错误 ${errorCount} 处 · 提醒 ${warningCount} 条\n${allIssues
                .map((i) => `- [${i.level === 'error' ? '错' : '醒'}] ${i.file}: ${i.message}`)
                .join('\n')}`;
        return {
            ok: errorCount === 0,
            errorCount,
            warningCount,
            report: { ...report, errorCount, warningCount, issues: allIssues },
            message: summaryText,
        };
    }
    async syncToStLibrary() {
        if (!this.hasWorld || this.confirmBeforeWrite) {
            return { synced: false, fileName: '', reason: this.confirmBeforeWrite ? '待确认暂存中' : '未选卡' };
        }
        return syncWorldToStLibrary(this.worldDir, this.worldName, this.userDirs);
    }
    getStagedProposals() {
        return Array.from(this.staged.values());
    }
    /** 构建给模型看的当前世界书目录与常驻设定上下文 */
    async buildContextSnapshot(watchingFile, selectedText) {
        if (!this.hasWorld) {
            return '【当前状态】作者还没有选定具体角色卡（正在自由聊想法阶段）。你可以先和作者讨论创意，待方向明确时直接调用建卡工具新建角色卡并开始写文件。';
        }
        const files = await this.listFiles();
        const fileLines = files.message.split('\n');
        const fileListSummary = fileLines.length > 60
            ? `${fileLines.slice(0, 60).join('\n')}\n…（共 ${files.count} 份文件，可用 list_files / search_files 查看其余）`
            : files.message;
        const parts = [`【当前角色卡：${this.worldName}】\n文件清单：\n${fileListSummary.slice(0, 4200)}`];
        // 若有 _原卡.json，附带一行精简提示，不塞原文
        const hasRaw = await exists(path.join(this.worldDir, '_原卡.json'));
        if (hasRaw) {
            const legacySummary = await this.readLegacyCard('');
            if (legacySummary.ok) {
                parts.push(`【旧酒馆原卡摘要（如需详读某块请用原卡检索工具）】\n${legacySummary.message.slice(0, 1800)}`);
            }
        }
        // 带入作者正在中栏查看的文件及选中片段
        if (watchingFile) {
            const wf = await this.readFile(watchingFile, 0, 8000);
            if (wf.ok) {
                let block = `【作者当前在中栏查看的文件：${watchingFile}】\n${wf.message}`;
                if (selectedText && selectedText.trim()) {
                    block += `\n\n【作者用鼠标选中的片段】\n${selectedText.trim().slice(0, 4000)}`;
                }
                parts.push(block);
            }
        }
        return parts.join('\n\n');
    }
}
//# sourceMappingURL=studio-toolbox.js.map