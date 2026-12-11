/**
 * 叙忆（Narramem）按次兼容伪 Agent 写卡引擎（1:1 完整补全 `写卡agent.py` 协议）
 * - 零 Function Calling 依赖，任意纯对话模型/中转均可稳跑；
 * - 支持可选套用玩家自己在酒馆安装的任意预设壳（`presetShellName`），兼顾开源合规与玩家自由度；
 * - 支持不选卡先聊想法并由模型发 `《建卡:卡名|简介》` 自动建卡；
 * - 支持 `confirmBeforeWrite` 写前确认（暂存红绿 Diff 草案）与直写自动快照双态；
 * - 兼容 `《改》` 的 `原: >>> 新:` 与 `《原》...《新》...` 双语法，保留 `《完》` 截断硬拦截。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { BUILTIN_AGENT_PRESET, BUILTIN_AGENT_PRESET_ID } from '@narramem/prompt-core';
import { runAgent } from '../gateway/run-agent.js';
import { exists, readJsonSafe } from '../kernel/storage-adapter.js';
import { appendStudioChatMsg, readStudioChatHistory, recordStudioUndoTurn, } from './card-writer-store.js';
import { BUILTIN_GUIDES, getGuideByName } from './guides.js';
import { StudioToolbox } from './studio-toolbox.js';
export const STUDIO_MAX_STEPS = 16;
export const STUDIO_SUB_MAX_STEPS = 8;
const MODULE_GUIDE_MAP = {
    世界观: ['写卡必读', '卡的格式'],
    人设: ['人物生境', '卡的格式', '写卡规范'],
    变量面板: ['变量与界面'],
    开场白: ['写卡必读', '卡的格式', '人物生境'],
    老卡转化: ['拆老卡', '变量与界面', '卡的格式'],
    大前端卡: ['变量与界面'],
};
function parseEditPairs(body) {
    // 1. 兼容新酒馆原版 《原》...《新》... 多段语法
    if (body.includes('《原》') && body.includes('《新》')) {
        const pairs = [];
        const lines = body.replace(/\r\n/g, '\n').split('\n');
        let state = '';
        let orig = [];
        let next = [];
        for (const ln of lines) {
            const s = ln.trim();
            if (s === '《原》') {
                if (state === 'next') {
                    pairs.push({ oldText: orig.join('\n'), newText: next.join('\n') });
                    orig = [];
                    next = [];
                }
                state = 'orig';
            }
            else if (s === '《新》') {
                state = 'next';
            }
            else if (state === 'orig') {
                orig.push(ln);
            }
            else if (state === 'next') {
                next.push(ln);
            }
        }
        if (state === 'next') {
            pairs.push({ oldText: orig.join('\n'), newText: next.join('\n') });
        }
        return pairs;
    }
    // 2. 兼容 原: ... >>> 新: ... 语法
    const splitIdx = body.indexOf('>>>');
    if (splitIdx >= 0) {
        const replaceTarget = body.slice(0, splitIdx).replace(/^原[：:]\s*\r?\n?/, '').trimEnd();
        const replaceWith = body.slice(splitIdx + 3).replace(/^\r?\n?新[：:]\s*\r?\n?/, '');
        return [{ oldText: replaceTarget, newText: replaceWith }];
    }
    return [];
}
function stripOuterFence(text) {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    while (lines.length && !lines[0].trim())
        lines.shift();
    while (lines.length && !lines[lines.length - 1].trim())
        lines.pop();
    if (lines.length >= 2 && lines[0].trim().startsWith('```') && lines[lines.length - 1].trim() === '```') {
        lines.shift();
        lines.pop();
    }
    return lines.join('\n');
}
/**
 * 纯文本 `《指令》` 协议解析器（零 Function Calling 依赖，任意模型稳定工作）：
 * - 必须以 `《完》` 结尾，否则标记 `complete: false` 拒落盘防截断脏写；
 * - 支持块级指令 `《写卡:路径》...《/写卡》`、`《改:路径》...《/改》`、`《追加:路径》...《/追加》`、`《简介》...《/简介》`；
 * - 支持单行指令 `《列》`、`《读:路径》`、`《搜:词》`、`《教程:名》`、`《原卡:词》`、`《体检》`、`《删:路径》`、`《建卡:卡名|简介》`、`《派:模块名|任务》`。
 */
export function parseStudioCommands(rawText) {
    const text = String(rawText || '');
    const complete = /《完》\s*$/.test(text.trim());
    const stripped = text.replace(/《完》\s*$/, '').trim();
    const commands = [];
    const positioned = [];
    let remainder = stripped;
    const blockRe = /《(写卡|改|追加|简介)(?:[：:]([^》\n]+))?》([\s\S]*?)《\/\1》/g;
    for (const m of stripped.matchAll(blockRe)) {
        const kind = m[1];
        const arg = (m[2] || '').trim();
        const rawBody = (m[3] || '').replace(/^\r?\n/, '').replace(/\r?\n$/, '');
        const body = kind === '写卡' || kind === '追加' ? stripOuterFence(rawBody) : rawBody;
        if (kind === '改') {
            const pairs = parseEditPairs(body);
            positioned.push({
                idx: m.index ?? 0,
                cmd: {
                    kind,
                    arg,
                    body,
                    replaceTarget: pairs[0]?.oldText,
                    replaceWith: pairs[0]?.newText,
                    replacePairs: pairs,
                },
            });
        }
        else {
            positioned.push({ idx: m.index ?? 0, cmd: { kind, arg, body } });
        }
    }
    // 用等长空格替换已提取的多行块，保留后续单行指令的精确字符位置
    remainder = stripped.replace(blockRe, (full) => ' '.repeat(full.length));
    const lineRe = /^[ \t]*《(列|读|搜|教程|原卡|体检|删|派|建卡)(?:[：:]([^》\n]*))?》[ \t]*$/gm;
    for (const m of remainder.matchAll(lineRe)) {
        positioned.push({
            idx: m.index ?? 0,
            cmd: {
                kind: m[1],
                arg: (m[2] || '').trim(),
                body: '',
            },
        });
    }
    // 严格按原文出现顺序排列（确保 《建卡》→《读》→《写卡》→《体检》 顺序永不颠倒）
    positioned.sort((a, b) => a.idx - b.idx);
    for (const p of positioned)
        commands.push(p.cmd);
    const replyText = stripped
        .replace(blockRe, '\n')
        .replace(lineRe, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return { complete, commands, replyText };
}
const STUDIO_SYSTEM_PROMPT = `你是「叙忆（Narramem）」伪 IDE 对话式写卡总控助手（按次兼容模式）。
作者只需要用大白话和你聊天或提改卡想法，你通过下面的纯文本书名号指令直接建卡、读教程、读写文件并跑体检。

【可用指令（每条独占一行，严禁编造其他指令）】
- 《建卡:卡名|简介》 ：当前未选卡或作者要求新建卡时，创建新角色卡并切换过去
- 《列》 ：列出当前角色卡全部文件
- 《读:相对路径》 ：读取文件内容并获取修改哈希锁（**修改或删除已有文件前必须先读！**）
- 《搜:关键词》 ：在当前角色卡全部文件中搜索关键词
- 《教程:教程名》 ：读取完整官方写卡教程（可选：${BUILTIN_GUIDES.map((g) => g.id).join(' / ')}）
- 《原卡:关键词》 ：从旧酒馆导入的 \`_原卡.json\` 检索摘要（留空）、「主字段」或某条世界书原文
- 《体检》 ：对整张角色卡跑全量语义校验（抓死条目、变量语法错、写死玩家名等）
- 《写卡:相对路径》
完整文件内容
《/写卡》 ：新建或整篇覆写文件（严禁写“其余不变/省略”）
- 《改:相对路径》
《原》
要替换的原文
《新》
替换后的新内容
《/改》 ：精准局部修改（也支持 \`原: ... >>> 新: ...\`）
- 《追加:相对路径》
追加内容
《/追加》 ：在文件末尾追加内容
- 《删:相对路径》 ：删除文件（需先《读》）
- 《简介》
卡片简介
《/简介》 ：更新卡片简介与标签
- 《派:模块名|任务说明》 ：派发专职子模块（世界观/人设/变量面板/开场白/老卡转化/大前端卡）专注执行

【铁律】
1. **每次回复最后一行必须单独输出 \`《完》\`**（缺失 \`《完》\` 会被视为网络截断，整轮指令全部作废不落盘）。
2. 新建卡或转化老卡前先 \`《教程:写卡必读》\`（老卡再读 \`《教程:拆老卡》\`）；写完务必跑 \`《体检》\` 并将硬错误修到 0 再汇报给作者！
3. 当你发出指令后，程序会自动执行并把结果回传给你进入下一步；全部完成或只需与作者讨论时，直接输出自然语言回复并以 \`《完》\` 收尾。
4. 所有玩家称谓统一写 \`{{user}}\`；严禁写 MVU \`<UpdateVariable>\`、EJS \`<% %>\` 或 \`window.TavernHelper\` / jQuery。`;
async function loadPresetShell(name, userDirs) {
    const target = name.replace(/\.json$/i, '');
    if (!target)
        return undefined;
    if (target === BUILTIN_AGENT_PRESET_ID || target === '__narramem_agent_preset__') {
        return BUILTIN_AGENT_PRESET;
    }
    const dir = userDirs?.openaiSettings || (userDirs?.root ? path.join(userDirs.root, 'OpenAI Settings') : '');
    if (!dir || !(await exists(dir)))
        return undefined;
    const files = (await fs.readdir(dir)).filter((f) => f.toLowerCase().endsWith('.json'));
    const matched = files.find((f) => f.replace(/\.json$/i, '') === target) ||
        files.find((f) => f.replace(/\.json$/i, '').trim() === target.trim());
    if (!matched)
        return undefined;
    return readJsonSafe(path.join(dir, matched), undefined);
}
/**
 * 若玩家为按次模式选择了自己的 SillyTavern 预设壳，提取该预设中启用的系统指令包裹外层，
 * 绝不破坏叙忆的写卡指令协议，且不修改原 ST 预设文件。
 */
async function buildShellSystemPrompt(presetShellName, userDirs) {
    const cleanName = String(presetShellName || '').trim();
    if (!cleanName || cleanName === 'default')
        return STUDIO_SYSTEM_PROMPT;
    try {
        const preset = await loadPresetShell(cleanName, userDirs);
        if (!preset)
            return STUDIO_SYSTEM_PROMPT;
        const prompts = Array.isArray(preset.prompts) ? preset.prompts : [];
        const orderEntries = Array.isArray(preset.prompt_order)
            ? (preset.prompt_order.find((x) => x?.character_id === 100001) || preset.prompt_order[0])?.order || []
            : [];
        const enabledIds = new Set(orderEntries.filter((o) => o && o.enabled !== false).map((o) => String(o.identifier)));
        const shellPieces = [];
        for (const p of prompts) {
            if (!p || p.marker || !String(p.content || '').trim())
                continue;
            if (enabledIds.size > 0 && !enabledIds.has(String(p.identifier)))
                continue;
            if (enabledIds.size === 0 && p.enabled === false)
                continue;
            const role = String(p.role || 'system');
            if (role === 'system') {
                shellPieces.push(String(p.content).trim());
            }
        }
        const shellText = shellPieces.join('\n\n').slice(0, 6000);
        if (!shellText)
            return STUDIO_SYSTEM_PROMPT;
        return `${shellText}\n\n---\n\n${STUDIO_SYSTEM_PROMPT}`;
    }
    catch {
        return STUDIO_SYSTEM_PROMPT;
    }
}
/**
 * 按次兼容伪 Agent 主循环（Generator，实时产出步骤事件供伪 IDE 展示动作轨迹与 Diff）。
 */
export async function* runStudioChatTurn(params) {
    const toolbox = new StudioToolbox(params.userNarramemRoot, params.worldName, Boolean(params.confirmBeforeWrite), params.userDirs);
    const chatKey = toolbox.worldName || '_draft';
    const history = await readStudioChatHistory(params.userNarramemRoot, chatKey);
    await appendStudioChatMsg(params.userNarramemRoot, chatKey, {
        ts: new Date().toISOString(),
        role: 'user',
        content: params.userMessage,
    });
    const systemPrompt = await buildShellSystemPrompt(params.presetShellName, params.userDirs);
    const snapshot = await toolbox.buildContextSnapshot(params.watchingFile, params.selectedText);
    let attBlock = '';
    if (Array.isArray(params.attachments) && params.attachments.length > 0) {
        for (const att of params.attachments.slice(0, 4)) {
            attBlock += `\n\n【作者附上的参考附件：${att.name}】\n${String(att.content || '').slice(0, 8000)}`;
        }
    }
    const compactHistory = params.freshContext
        ? []
        : history.slice(-10).map((m) => ({
            role: m.role,
            content: m.content.length > 2200 ? `${m.content.slice(0, 2200)}\n…（历史消息已截断以防上下文溢出）` : m.content,
        }));
    const messages = [
        { role: 'system', content: systemPrompt },
        ...compactHistory,
        {
            role: 'user',
            content: `${snapshot}${attBlock}\n\n作者说：\n${params.userMessage}`,
        },
    ];
    let finalReply = '';
    for (let step = 1; step <= STUDIO_MAX_STEPS; step++) {
        yield {
            type: 'phase',
            text: `按次引擎思考中（第 ${step}/${STUDIO_MAX_STEPS} 步${params.presetShellName && params.presetShellName !== 'default' ? ` · 预设壳：${params.presetShellName}` : ''}）…`,
        };
        let rawOut = '';
        for await (const ev of runAgent({
            agentId: 'write_card',
            userDirs: params.userDirs,
            userDataRoot: params.userNarramemRoot,
            targetOverride: params.targetOverride,
            messages,
            toolRounds: 0,
            signal: params.signal,
        })) {
            if (ev.type === 'error') {
                yield { type: 'error', message: ev.text };
                return;
            }
            if (ev.type === 'result')
                rawOut = ev.body;
        }
        const parsed = parseStudioCommands(rawOut);
        // 截断硬保护：有写指令但缺少《完》绝不落盘！
        if (!parsed.complete && parsed.commands.some((c) => ['写卡', '改', '追加', '删', '简介'].includes(c.kind))) {
            const warn = '检测到输出未以《完》收尾（可能被截断），为保护文件完整已拒绝落盘，请完整重试并以《完》结尾。';
            yield { type: 'action', cmd: '截断拦截', target: '安全守卫', ok: false, detail: warn };
            toolbox.actions.push({ id: `s${step}_trunc`, cmd: '截断拦截', target: '安全守卫', ok: false, detail: warn });
            messages.push({ role: 'assistant', content: rawOut });
            messages.push({ role: 'user', content: warn });
            continue;
        }
        if (parsed.commands.length === 0) {
            finalReply = parsed.replyText || rawOut.replace(/《完》\s*$/, '').trim();
            yield { type: 'reply', text: finalReply };
            break;
        }
        const feedbacks = [];
        for (const cmd of parsed.commands) {
            if (cmd.kind === '建卡') {
                const [namePart, ...rest] = cmd.arg.split(/[|｜]/);
                const res = await toolbox.createCard(namePart || '', rest.join('|'));
                yield { type: 'action', cmd: '建卡', target: res.worldName || cmd.arg, ok: res.ok, detail: res.message };
                toolbox.actions.push({
                    id: `s${step}_cc`,
                    cmd: '建卡',
                    target: res.worldName || cmd.arg,
                    ok: res.ok,
                    detail: res.message,
                });
                if (res.ok && res.worldName) {
                    yield { type: 'card_created', worldName: res.worldName, summary: rest.join('|') };
                }
                feedbacks.push(res.message);
            }
            else if (cmd.kind === '列') {
                const res = await toolbox.listFiles();
                yield { type: 'action', cmd: '列目录', target: toolbox.worldName || '目录', ok: res.ok, detail: `共 ${res.count} 份文件` };
                toolbox.actions.push({
                    id: `s${step}_ls`,
                    cmd: '列目录',
                    target: toolbox.worldName || '目录',
                    ok: res.ok,
                    detail: `共 ${res.count} 份文件`,
                });
                feedbacks.push(`【目录】\n${res.message}`);
            }
            else if (cmd.kind === '读') {
                const [fPart, offPart, limPart] = cmd.arg.split(/[|｜]/);
                const res = await toolbox.readFile(fPart || '', Number(offPart || 0), Number(limPart || 24000));
                yield {
                    type: 'action',
                    cmd: '读文件',
                    target: res.path || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? '已读并加锁' : res.message.slice(0, 120),
                    file: res.path || cmd.arg,
                };
                toolbox.actions.push({
                    id: `s${step}_rd`,
                    cmd: '读文件',
                    target: res.path || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? '已读并加锁' : res.message.slice(0, 120),
                    file: res.path || cmd.arg,
                });
                feedbacks.push(res.message);
            }
            else if (cmd.kind === '搜') {
                const res = await toolbox.searchFiles(cmd.arg);
                yield { type: 'action', cmd: '搜索', target: cmd.arg, ok: res.ok, detail: `命中 ${res.hits} 处` };
                toolbox.actions.push({ id: `s${step}_s`, cmd: '搜索', target: cmd.arg, ok: res.ok, detail: `命中 ${res.hits} 处` });
                feedbacks.push(`【搜索：${cmd.arg}】\n${res.message}`);
            }
            else if (cmd.kind === '教程') {
                const res = toolbox.readGuide(cmd.arg);
                yield {
                    type: 'action',
                    cmd: '读教程',
                    target: res.title || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? `已加载《${res.title}》` : res.message,
                };
                toolbox.actions.push({
                    id: `s${step}_g`,
                    cmd: '读教程',
                    target: res.title || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? `已加载《${res.title}》` : res.message,
                });
                feedbacks.push(res.message);
            }
            else if (cmd.kind === '原卡') {
                const res = await toolbox.readLegacyCard(cmd.arg);
                yield { type: 'action', cmd: '读原卡', target: cmd.arg || '摘要', ok: res.ok, detail: res.ok ? '已提取原卡片段' : res.message };
                toolbox.actions.push({
                    id: `s${step}_raw`,
                    cmd: '读原卡',
                    target: cmd.arg || '摘要',
                    ok: res.ok,
                    detail: res.ok ? '已提取原卡片段' : res.message,
                });
                feedbacks.push(res.message);
            }
            else if (cmd.kind === '体检') {
                const res = await toolbox.runAudit();
                yield {
                    type: 'action',
                    cmd: '全卡体检',
                    target: toolbox.worldName || '全卡',
                    ok: res.ok,
                    detail: `硬错 ${res.errorCount} · 提醒 ${res.warningCount}`,
                };
                toolbox.actions.push({
                    id: `s${step}_au`,
                    cmd: '全卡体检',
                    target: toolbox.worldName || '全卡',
                    ok: res.ok,
                    detail: `硬错 ${res.errorCount} · 提醒 ${res.warningCount}`,
                });
                feedbacks.push(res.message);
            }
            else if (cmd.kind === '写卡') {
                const res = await toolbox.writeFile(cmd.arg, cmd.body);
                yield {
                    type: 'action',
                    cmd: '写卡',
                    target: res.path || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? `${cmd.body.length} 字${res.pending ? '（待确认）' : ''}` : res.message.slice(0, 160),
                    file: res.path || cmd.arg,
                };
                toolbox.actions.push({
                    id: `s${step}_wr`,
                    cmd: '写卡',
                    target: res.path || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? `${cmd.body.length} 字` : res.message.slice(0, 160),
                    file: res.path || cmd.arg,
                });
                if (res.ok && res.path)
                    yield { type: 'file_changed', path: res.path, pending: res.pending };
                feedbacks.push(res.message);
            }
            else if (cmd.kind === '改') {
                const pairs = cmd.replacePairs && cmd.replacePairs.length > 0
                    ? cmd.replacePairs
                    : cmd.replaceTarget
                        ? [{ oldText: cmd.replaceTarget, newText: cmd.replaceWith ?? '' }]
                        : [];
                const res = await toolbox.editFile(cmd.arg, pairs);
                yield {
                    type: 'action',
                    cmd: '局部改',
                    target: res.path || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? `已替换 ${pairs.length} 处` : res.message.slice(0, 160),
                    file: res.path || cmd.arg,
                };
                toolbox.actions.push({
                    id: `s${step}_ed`,
                    cmd: '局部改',
                    target: res.path || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? `已替换 ${pairs.length} 处` : res.message.slice(0, 160),
                    file: res.path || cmd.arg,
                });
                if (res.ok && res.path)
                    yield { type: 'file_changed', path: res.path, pending: res.pending };
                feedbacks.push(res.message);
            }
            else if (cmd.kind === '追加') {
                const res = await toolbox.appendFile(cmd.arg, cmd.body);
                yield {
                    type: 'action',
                    cmd: '追加',
                    target: res.path || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? '已追加' : res.message.slice(0, 160),
                    file: res.path || cmd.arg,
                };
                toolbox.actions.push({
                    id: `s${step}_ap`,
                    cmd: '追加',
                    target: res.path || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? '已追加' : res.message.slice(0, 160),
                    file: res.path || cmd.arg,
                });
                if (res.ok && res.path)
                    yield { type: 'file_changed', path: res.path, pending: res.pending };
                feedbacks.push(res.message);
            }
            else if (cmd.kind === '删') {
                const res = await toolbox.deleteFile(cmd.arg);
                yield {
                    type: 'action',
                    cmd: '删除',
                    target: res.path || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? '已删除' : res.message.slice(0, 160),
                    file: res.path || cmd.arg,
                };
                toolbox.actions.push({
                    id: `s${step}_rm`,
                    cmd: '删除',
                    target: res.path || cmd.arg,
                    ok: res.ok,
                    detail: res.ok ? '已删除' : res.message.slice(0, 160),
                    file: res.path || cmd.arg,
                });
                if (res.ok && res.path)
                    yield { type: 'file_changed', path: res.path, deleted: true, pending: res.pending };
                feedbacks.push(res.message);
            }
            else if (cmd.kind === '简介') {
                const res = await toolbox.updateCardMeta(cmd.body);
                yield { type: 'action', cmd: '更新简介', target: '_卡片信息.json', ok: res.ok, detail: res.message.slice(0, 120), file: '_卡片信息.json' };
                toolbox.actions.push({
                    id: `s${step}_m`,
                    cmd: '更新简介',
                    target: '_卡片信息.json',
                    ok: res.ok,
                    detail: res.message.slice(0, 120),
                    file: '_卡片信息.json',
                });
                feedbacks.push(res.message);
            }
            else if (cmd.kind === '派') {
                const [modName, taskDesc] = cmd.arg.split(/[|｜]/).map((s) => s.trim());
                const guideNames = MODULE_GUIDE_MAP[modName || ''] || ['写卡必读'];
                const guideTexts = guideNames
                    .map((n) => getGuideByName(n))
                    .filter(Boolean)
                    .map((g) => `【参考教程：${g.title}】\n${g.content}`)
                    .join('\n\n');
                yield {
                    type: 'action',
                    cmd: '派发模块',
                    target: modName || '通用',
                    ok: true,
                    detail: `已挂载教程：${guideNames.join('、')}`,
                };
                toolbox.actions.push({
                    id: `s${step}_sub`,
                    cmd: '派发模块',
                    target: modName || '通用',
                    ok: true,
                    detail: `已挂载教程：${guideNames.join('、')}`,
                });
                feedbacks.push(`【专职模块「${modName || '通用'}」已就绪，请立即按教程完成任务：${taskDesc || ''}】\n${guideTexts}`);
            }
        }
        messages.push({ role: 'assistant', content: rawOut });
        messages.push({
            role: 'user',
            content: `指令执行结果如下：\n\n${feedbacks.join('\n\n')}\n\n请根据结果继续下一步操作；若已全部完成，请直接给作者清晰的自然语言汇报并以《完》收尾。`,
        });
    }
    const proposals = toolbox.getStagedProposals();
    if (proposals.length > 0) {
        yield { type: 'proposals', items: proposals };
    }
    let turnId = 0;
    let stSync = { synced: false, fileName: '' };
    const session = toolbox.getSession();
    if (toolbox.hasWorld && !params.confirmBeforeWrite && session && session.turnChanges.length > 0) {
        turnId = await recordStudioUndoTurn(params.userNarramemRoot, toolbox.worldName, session.turnChanges);
        stSync = await toolbox.syncToStLibrary();
        if (stSync.synced) {
            yield {
                type: 'action',
                cmd: '同步至酒馆卡库',
                target: stSync.fileName,
                ok: true,
                detail: '已生成带金色「叙忆」标签的标准 PNG 角色卡',
            };
        }
    }
    const auditRes = toolbox.hasWorld ? await toolbox.runAudit() : { report: null };
    const replyText = finalReply ||
        (proposals.length > 0
            ? `已生成 ${proposals.length} 份待确认修改草案，请在中栏核对 Diff 后点击「确认保存」。`
            : `已完成 ${toolbox.changedFiles.length} 份文件更新：${toolbox.changedFiles.join('、') || '无文件变更'}。`);
    const finalChatKey = toolbox.worldName || chatKey;
    if (finalChatKey !== chatKey) {
        await appendStudioChatMsg(params.userNarramemRoot, finalChatKey, {
            ts: new Date().toISOString(),
            role: 'user',
            content: params.userMessage,
        });
    }
    await appendStudioChatMsg(params.userNarramemRoot, finalChatKey, {
        ts: new Date().toISOString(),
        role: 'assistant',
        content: replyText,
        actions: toolbox.actions.map((a) => ({ cmd: a.cmd, target: a.target, ok: a.ok, detail: a.detail })),
        changedFiles: toolbox.changedFiles,
        turnId,
    });
    yield {
        type: 'done',
        reply: replyText,
        worldName: toolbox.worldName,
        changedFiles: toolbox.changedFiles,
        proposals,
        turnId,
        audit: auditRes.report,
        stSynced: stSync.synced,
        stFileName: stSync.fileName,
        mode: 'pseudo',
    };
}
//# sourceMappingURL=write-card-agent.js.map