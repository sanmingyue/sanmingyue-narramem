import fs from 'node:fs/promises';
import path from 'node:path';
import { runAgent } from '../gateway/run-agent.js';
import { ensureDir, exists, readTextSafe, writeAtomic } from '../kernel/storage-adapter.js';
import { SNAP_PARTS } from '../runtime/snapshot-manager.js';
export const TIDY_EVERY = 10;
const TIDY_LEDGER = '整理账.jsonl';
const TIDY_ROLLBACK_REL = path.join('整理', '回滚');
const TIDY_ARCHIVE_REL = path.join('整理', '原件');
const EDITABLE_FILES = ['scene.md', '知情.md', '连锁.md', 'pending.md', '元指令.md', '要你定.md'];
const EDITABLE_DIRS = ['characters', '记忆', '性爱', 'timeline'];
async function appendTidyLog(saveDir, row) {
    const logPath = path.join(saveDir, TIDY_LEDGER);
    await fs.appendFile(logPath, `${JSON.stringify({ ...row, ts: Date.now() })}\n`, 'utf8');
}
export async function readTidyLedger(saveDir, runs = 1) {
    const raw = await readTextSafe(path.join(saveDir, TIDY_LEDGER));
    if (!raw.trim())
        return [];
    const rows = [];
    for (const ln of raw.split(/\r?\n/)) {
        if (!ln.trim())
            continue;
        try {
            rows.push(JSON.parse(ln));
        }
        catch {
            // skip
        }
    }
    const out = [];
    let count = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
        const r = rows[i];
        out.push(r);
        if (r.op === '开始') {
            count += 1;
            if (count >= runs)
                break;
        }
    }
    return out.reverse();
}
export async function canRollbackTidy(saveDir) {
    return exists(path.join(saveDir, TIDY_ROLLBACK_REL));
}
/**
 * 整理前备份全部 18 个 SNAP_PARTS 至 `整理/回滚/`，支持一键整次回滚（正文不动）。
 */
export async function saveTidyRollback(saveDir) {
    const rollbackDir = path.join(saveDir, TIDY_ROLLBACK_REL);
    await fs.rm(rollbackDir, { recursive: true, force: true });
    await ensureDir(rollbackDir);
    for (const part of SNAP_PARTS) {
        const src = path.join(saveDir, part);
        if (!(await exists(src)))
            continue;
        const dst = path.join(rollbackDir, part);
        const stat = await fs.stat(src);
        if (stat.isDirectory()) {
            await fs.cp(src, dst, { recursive: true, force: true });
        }
        else {
            await ensureDir(path.dirname(dst));
            await fs.copyFile(src, dst);
        }
    }
    await writeAtomic(path.join(rollbackDir, '.存于'), `${Date.now()}\n`);
}
export async function rollbackTidyOnce(saveDir) {
    const rollbackDir = path.join(saveDir, TIDY_ROLLBACK_REL);
    if (!(await exists(rollbackDir)))
        return false;
    for (const part of SNAP_PARTS) {
        const live = path.join(saveDir, part);
        const saved = path.join(rollbackDir, part);
        await fs.rm(live, { recursive: true, force: true });
        if (!(await exists(saved)))
            continue;
        const stat = await fs.stat(saved);
        if (stat.isDirectory()) {
            await fs.cp(saved, live, { recursive: true, force: true });
        }
        else {
            await ensureDir(path.dirname(live));
            await fs.copyFile(saved, live);
        }
    }
    await appendTidyLog(saveDir, { op: '回滚', ok: true, detail: '档案已整次回滚至本次整理之前' });
    return true;
}
async function archiveRemovedFile(saveDir, src, tag) {
    if (!(await exists(src)))
        return;
    const dstDir = path.join(saveDir, TIDY_ARCHIVE_REL, tag);
    await ensureDir(dstDir);
    const dst = path.join(dstDir, path.basename(src));
    await fs.rm(dst, { recursive: true, force: true });
    await fs.cp(src, dst, { recursive: true, force: true });
    await fs.rm(src, { recursive: true, force: true });
}
async function collectEditableMdFiles(saveDir) {
    const out = [];
    for (const f of EDITABLE_FILES) {
        const full = path.join(saveDir, f);
        if (await exists(full))
            out.push(full);
    }
    async function walk(dir) {
        if (!(await exists(dir)))
            return;
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const e of entries) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
                if (e.name === '原件')
                    continue;
                await walk(full);
            }
            else if (e.isFile() && e.name.endsWith('.md')) {
                out.push(full);
            }
        }
    }
    for (const d of EDITABLE_DIRS) {
        await walk(path.join(saveDir, d));
    }
    return out;
}
/**
 * 1:1 移植两步哨兵替换：支持「简称 -> 全名」（如 `小雨 -> 陈小雨`），彻底防止产生 `陈陈小雨`。
 */
export async function replaceNameReferences(saveDir, fromName, toName) {
    if (!fromName || !toName || fromName === toName)
        return [];
    const files = await collectEditableMdFiles(saveDir);
    const touched = [];
    const sentinel = '\x00__NM_RENAME_KEEP__\x00';
    for (const file of files) {
        const text = await readTextSafe(file);
        if (!text.includes(fromName))
            continue;
        const next = toName.includes(fromName)
            ? text.split(toName).join(sentinel).split(fromName).join(toName).split(sentinel).join(toName)
            : text.split(fromName).join(toName);
        if (next !== text) {
            await writeAtomic(file, next);
            touched.push(path.relative(saveDir, file).replace(/\\/g, '/'));
        }
    }
    return touched;
}
/**
 * 工具 1：改名（同步移动角色卡、记忆、性爱表与全部引用）。
 */
export async function tidyRenameChar(saveDir, fromName, toName) {
    const from = fromName.trim();
    const to = toName.trim();
    if (!from || !to || from === to)
        return '无效改名参数';
    const srcChar = path.join(saveDir, 'characters', `${from}.md`);
    const dstChar = path.join(saveDir, 'characters', `${to}.md`);
    if (!(await exists(srcChar)))
        return `未找到角色档案：${from}`;
    if (await exists(dstChar))
        return `目标角色档案已存在：${to}（如需合并请改用 merge_char）`;
    await fs.rename(srcChar, dstChar);
    const pairs = [
        [path.join(saveDir, '记忆', `${from}.md`), path.join(saveDir, '记忆', `${to}.md`)],
        [path.join(saveDir, '性爱', `${from}.md`), path.join(saveDir, '性爱', `${to}.md`)],
        [path.join(saveDir, '性爱', from), path.join(saveDir, '性爱', to)],
        [path.join(saveDir, '外观', `${from}.json`), path.join(saveDir, '外观', `${to}.json`)],
    ];
    for (const [s, d] of pairs) {
        if ((await exists(s)) && !(await exists(d))) {
            await ensureDir(path.dirname(d));
            await fs.rename(s, d);
        }
    }
    const touched = await replaceNameReferences(saveDir, from, to);
    await appendTidyLog(saveDir, { op: '改名', ok: true, detail: `${from} -> ${to}`, files: touched });
    return `已将「${from}」改名为「${to}」，同步更新 ${touched.length} 处引用。`;
}
/**
 * 工具 2：合并人（将 duplicate 合并进 target，原件归档至 `整理/原件/`，同步替换全部引用）。
 */
export async function tidyMergeChars(saveDir, duplicateName, targetName) {
    const dup = duplicateName.trim();
    const target = targetName.trim();
    if (!dup || !target || dup === target)
        return '无效合并参数';
    const dupChar = path.join(saveDir, 'characters', `${dup}.md`);
    const targetChar = path.join(saveDir, 'characters', `${target}.md`);
    if (!(await exists(dupChar)) || !(await exists(targetChar))) {
        return `找不到需要合并的双方档案：${dup} -> ${target}`;
    }
    const dupText = await readTextSafe(dupChar);
    const targetText = await readTextSafe(targetChar);
    await writeAtomic(targetChar, `${targetText.trimEnd()}\n\n<!-- 合并自 ${dup} -->\n${dupText.trim()}\n`);
    await archiveRemovedFile(saveDir, dupChar, `merge_${Date.now()}`);
    const dupMem = path.join(saveDir, '记忆', `${dup}.md`);
    const targetMem = path.join(saveDir, '记忆', `${target}.md`);
    if (await exists(dupMem)) {
        const dm = await readTextSafe(dupMem);
        const tm = await readTextSafe(targetMem);
        await ensureDir(path.dirname(targetMem));
        await writeAtomic(targetMem, `${tm.trimEnd()}\n\n${dm.trim()}\n`);
        await archiveRemovedFile(saveDir, dupMem, `merge_${Date.now()}`);
    }
    const touched = await replaceNameReferences(saveDir, dup, target);
    await appendTidyLog(saveDir, { op: '合并人', ok: true, detail: `${dup} -> ${target}`, files: touched });
    return `已将重复卡「${dup}」并入「${target}」，原件已归档，同步更新 ${touched.length} 处引用。`;
}
/**
 * 工具 3：精准删除某档案中的过期/重复行（仅限白名单目录）。
 */
export async function tidyDeleteLine(saveDir, relFile, needle) {
    const norm = relFile.replace(/\\/g, '/').replace(/^\/+/, '');
    const allowed = EDITABLE_FILES.includes(norm) || EDITABLE_DIRS.some((d) => norm.startsWith(`${d}/`));
    if (!allowed || norm.includes('..'))
        return `拒绝修改非档案路径：${relFile}`;
    const full = path.join(saveDir, norm);
    if (!(await exists(full)))
        return `文件不存在：${relFile}`;
    const lines = (await readTextSafe(full)).split(/\r?\n/);
    const filtered = lines.filter((ln) => !ln.includes(needle));
    const removed = lines.length - filtered.length;
    if (removed === 0)
        return `未匹配到要删除的行：${needle}`;
    await writeAtomic(full, filtered.join('\n'));
    await appendTidyLog(saveDir, { op: '删行', ok: true, detail: `${norm} 删 ${removed} 行`, files: [norm] });
    return `已在 ${norm} 中删除 ${removed} 行。`;
}
/**
 * 工具 4：压缩合并某角色早期多条记忆为一句话。
 */
export async function tidyCompressMemory(saveDir, charName, oldSnippets, mergedLine) {
    const memPath = path.join(saveDir, '记忆', `${charName.trim()}.md`);
    if (!(await exists(memPath)))
        return `未找到角色记忆文件：${charName}`;
    const lines = (await readTextSafe(memPath)).split(/\r?\n/);
    const kept = lines.filter((ln) => !oldSnippets.some((s) => s && ln.includes(s)));
    if (kept.length === lines.length)
        return '未找到匹配的旧记忆行';
    kept.push(`- ${mergedLine.trim()}`);
    await writeAtomic(memPath, kept.join('\n') + '\n');
    await appendTidyLog(saveDir, { op: '并记忆', ok: true, detail: `${charName} 合并 ${lines.length - kept.length + 1} 条` });
    return `已为「${charName}」合并早期记忆。`;
}
const TIDY_TOOLS = [
    {
        type: 'function',
        function: {
            name: 'read_archive',
            description: '读取存档中的指定档案文件（如 scene.md、characters/林晚.md）核对内容',
            parameters: {
                type: 'object',
                properties: { path: { type: 'string' } },
                required: ['path'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'rename_char',
            description: '将同一个人误用的简称/别名角色卡改名为正式全名，自动同步全盘引用',
            parameters: {
                type: 'object',
                properties: { from: { type: 'string' }, to: { type: 'string' } },
                required: ['from', 'to'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'merge_char',
            description: '将同一人被错建成两张的重复角色卡合并到目标主卡（原件归档不丢）',
            parameters: {
                type: 'object',
                properties: { duplicate: { type: 'string' }, target: { type: 'string' } },
                required: ['duplicate', 'target'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'delete_line',
            description: '删除档案中明显重复或已被推翻的过期记录行',
            parameters: {
                type: 'object',
                properties: { path: { type: 'string' }, needle: { type: 'string' } },
                required: ['path', 'needle'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'merge_memory',
            description: '将某角色多条零碎早期记忆合并为一条精炼记录',
            parameters: {
                type: 'object',
                properties: {
                    charName: { type: 'string' },
                    oldSnippets: { type: 'array', items: { type: 'string' } },
                    mergedLine: { type: 'string' },
                },
                required: ['charName', 'oldSnippets', 'mergedLine'],
            },
        },
    },
];
export async function maybeRunTidy(opts) {
    if (!opts.force && (opts.turn < TIDY_EVERY || opts.turn % TIDY_EVERY !== 0)) {
        return { ran: false, summary: `未到定期整理轮次（每 ${TIDY_EVERY} 轮）` };
    }
    const charDir = path.join(opts.saveDir, 'characters');
    const charNames = (await exists(charDir))
        ? (await fs.readdir(charDir)).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/i, ''))
        : [];
    if (charNames.length === 0)
        return { ran: false, summary: '暂无角色档案可整理' };
    await saveTidyRollback(opts.saveDir);
    await appendTidyLog(opts.saveDir, { op: '开始', ok: true, detail: `T${String(opts.turn).padStart(3, '0')} 定期整理` });
    const scene = await readTextSafe(path.join(opts.saveDir, 'scene.md'));
    const pending = await readTextSafe(path.join(opts.saveDir, 'pending.md'));
    const messages = [
        {
            role: 'system',
            content: '你是后台档案整理员。检查角色档案清单是否存在同人重卡、称呼不统一、明显过期重复行。\n' +
                '原则：只修确凿问题，绝不乱动正文；没有问题直接简短回复「档案干净无需改动」。',
        },
        {
            role: 'user',
            content: `当前角色卡清单（${charNames.length}人）：${charNames.join('、')}\n\n<scene.md>\n${scene.slice(0, 2000)}\n</scene.md>\n\n<pending.md>\n${pending.slice(0, 1500)}\n</pending.md>`,
        },
    ];
    let opCount = 0;
    let finalReply = '';
    for await (const ev of runAgent({
        agentId: 'tidy',
        userDirs: opts.userDirs,
        userDataRoot: opts.userNarramemRoot,
        targetOverride: opts.targetOverride,
        messages,
        tools: TIDY_TOOLS,
        toolRounds: 6,
        signal: opts.signal,
        onToolCall: async (name, args) => {
            if (name === 'read_archive') {
                const rel = String(args.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
                if (rel.includes('..'))
                    return '非法路径';
                return (await readTextSafe(path.join(opts.saveDir, rel))).slice(0, 6000) || '（空）';
            }
            opCount += 1;
            if (name === 'rename_char')
                return tidyRenameChar(opts.saveDir, String(args.from || ''), String(args.to || ''));
            if (name === 'merge_char')
                return tidyMergeChars(opts.saveDir, String(args.duplicate || ''), String(args.target || ''));
            if (name === 'delete_line')
                return tidyDeleteLine(opts.saveDir, String(args.path || ''), String(args.needle || ''));
            if (name === 'merge_memory') {
                return tidyCompressMemory(opts.saveDir, String(args.charName || ''), Array.isArray(args.oldSnippets) ? args.oldSnippets.map(String) : [], String(args.mergedLine || ''));
            }
            return '未知工具';
        },
    })) {
        if (ev.type === 'error')
            throw new Error(ev.text);
        if (ev.type === 'result')
            finalReply = ev.body;
    }
    return { ran: true, summary: `执行 ${opCount} 项整理操作（支持一键整次回滚）：${finalReply.slice(0, 80)}` };
}
//# sourceMappingURL=tidy.js.map