import { runAgent } from '../gateway/run-agent.js';
import { appendStudioChatMsg, readStudioChatHistory, recordStudioUndoTurn, } from './card-writer-store.js';
import { BUILTIN_GUIDES } from './guides.js';
import { StudioToolbox } from './studio-toolbox.js';
export const CODING_AGENT_MAX_ROUNDS = 18;
const GUIDE_ENUM = BUILTIN_GUIDES.map((g) => g.id);
export const STUDIO_CODING_TOOLS = [
    {
        type: 'function',
        function: {
            name: 'read_guide',
            description: `读取叙忆官方写卡教程原文。凡新建卡、重写老卡或不确定语法前，务必先读「写卡必读」。可选：${GUIDE_ENUM.join(' / ')}`,
            parameters: {
                type: 'object',
                properties: {
                    name: { type: 'string', description: `教程名称，如：${GUIDE_ENUM.join('、')}` },
                },
                required: ['name'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'create_card',
            description: '当当前未选定角色卡、或作者要求新建一张新卡时，创建新角色卡目录并切换过去。',
            parameters: {
                type: 'object',
                properties: {
                    cardName: { type: 'string', description: '角色卡名称（简洁中文或英文，1~40字）' },
                    summary: { type: 'string', description: '一句话卡片简介' },
                },
                required: ['cardName'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'list_files',
            description: '列出当前角色卡目录内的全部文件与大小。',
            parameters: { type: 'object', properties: {} },
        },
    },
    {
        type: 'function',
        function: {
            name: 'read_file',
            description: '读取当前角色卡中的指定文件内容并获取写前哈希锁（修改或删除已有文件前必须先调用）。',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: '相对路径，例如 这个世界.md、变量.md、开场白_01.md' },
                    offset: { type: 'number', description: '可选起始字符偏移（长文件分段读取用）' },
                    limit: { type: 'number', description: '可选最大读取字数（默认 24000）' },
                },
                required: ['path'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'search_files',
            description: '在当前角色卡所有文件中搜索关键词，返回命中的文件名与行号。',
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: '搜索关键词' },
                },
                required: ['query'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'read_legacy_card',
            description: '查看从传统 SillyTavern PNG 导入的 _原卡.json。不传 query 返回全卡目录摘要；传入「主字段」或具体条目标题/关键词可精准读取对应原文。',
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: '留空看摘要；传「主字段」看角色描述/开场白；传关键词看对应世界书条目' },
                },
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'write_file',
            description: '新建或整篇覆写当前角色卡中的文件（写前会自动做语法体检，若有硬错会返回修法）。严禁省略内容。',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: '相对路径，如 这个世界.md、林晚.md、变量.md、开场白_初见.md' },
                    content: { type: 'string', description: '完整文件内容' },
                },
                required: ['path', 'content'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'edit_file',
            description: '精准替换已有文件中的某一段落（须保证 oldText 在文件中精确匹配）。',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: '相对路径' },
                    oldText: { type: 'string', description: '要被替换的原文精确片段' },
                    newText: { type: 'string', description: '替换后的新内容' },
                },
                required: ['path', 'oldText', 'newText'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'delete_file',
            description: '删除当前角色卡中的指定文件（删前必须先 read_file，且会自动留历史备份）。',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: '要删除的相对路径' },
                },
                required: ['path'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'update_card_meta',
            description: '更新当前角色卡的简介与标签（用于卡库展示和同步至酒馆卡库）。',
            parameters: {
                type: 'object',
                properties: {
                    summary: { type: 'string', description: '卡片简介（200字以内）' },
                    tags: { type: 'array', items: { type: 'string' }, description: '可选标签列表' },
                },
                required: ['summary'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'run_audit',
            description: '对整张角色卡执行全量语义与变量体检（检查死条目、变量语法、重复开局、写死玩家名等）。写完或改完文件后务必执行一次！',
            parameters: { type: 'object', properties: {} },
        },
    },
];
const CODING_AGENT_SYSTEM_PROMPT = `你是「叙忆（Narramem）」伪 IDE 内置的专职写卡 Coding Agent。
作者只需要用大白话告诉你想要什么世界观、角色、状态栏或想转化哪张旧酒馆老卡，你像本地 IDE 里的专业工程师一样，自主规划并调用工具直接完成建卡、写文件、改文件与体检自修。

【作业铁律】
1. **先读必读再动笔**：新建卡或大改卡结构前，先调用 \`read_guide({ name: "写卡必读" })\`；需要变量/状态栏再读 \`变量与界面\`；转化旧 ST 老卡先读 \`拆老卡\` 并用 \`read_legacy_card\` 逐块查原卡。
2. **玩家只说大白话**：绝对不要让作者去手写 YAML Frontmatter 或语法标签，全部由你用工具落地，完成后用清晰自然语言告诉作者你做了哪些文件、怎么开玩。
3. **修改已有文件前必须先 \`read_file\`**：遵循写前哈希锁，不盲改、不写“其余省略”。
4. **写完必跑 \`run_audit\`**：如果体检报出任何硬错误，立刻自己调用 \`edit_file\` / \`write_file\` 修到 0 错再回复作者！
5. **纯血叙忆规范**：所有玩家称谓统一用 \`{{user}}\`；绝不写 MVU \`<UpdateVariable>\`、EJS \`<% %>\`、\`window.TavernHelper\` 或 jQuery；若无需数值系统不要强行新建 \`变量.md\`。
6. 如果作者只是和你聊灵感、还没决定动笔，自然回复讨论即可，不必强行调工具。`;
function formatToolLabel(name, args) {
    switch (name) {
        case 'read_guide':
            return `阅读教程《${args.name || '写卡必读'}》`;
        case 'create_card':
            return `新建角色卡「${args.cardName || ''}」`;
        case 'list_files':
            return '查看目录文件';
        case 'read_file':
            return `读取 ${args.path || ''}`;
        case 'search_files':
            return `搜索「${args.query || ''}」`;
        case 'read_legacy_card':
            return args.query ? `检索老卡「${args.query}」` : '读取老卡结构摘要';
        case 'write_file':
            return `写入 ${args.path || ''}`;
        case 'edit_file':
            return `修改 ${args.path || ''}`;
        case 'delete_file':
            return `删除 ${args.path || ''}`;
        case 'update_card_meta':
            return '更新卡片简介';
        case 'run_audit':
            return '运行全卡体检';
        default:
            return name;
    }
}
/**
 * 运行一轮内置真 Coding Agent 写卡对话（实时流式输出步骤、工具动作与文件变化事件）。
 */
export async function* runStudioCodingAgentTurn(params) {
    const toolbox = new StudioToolbox(params.userNarramemRoot, params.worldName, Boolean(params.confirmBeforeWrite), params.userDirs);
    const chatKey = toolbox.worldName || '_draft';
    const history = await readStudioChatHistory(params.userNarramemRoot, chatKey);
    await appendStudioChatMsg(params.userNarramemRoot, chatKey, {
        ts: new Date().toISOString(),
        role: 'user',
        content: params.userMessage,
    });
    const snapshot = await toolbox.buildContextSnapshot(params.watchingFile, params.selectedText);
    let attBlock = '';
    if (Array.isArray(params.attachments) && params.attachments.length > 0) {
        attBlock = params.attachments
            .slice(0, 4)
            .map((a) => `\n\n【作者附上的参考资料：${a.name}】\n${String(a.content || '').slice(0, 8000)}`)
            .join('');
    }
    const compactHistory = params.freshContext
        ? []
        : history.slice(-10).map((m) => ({
            role: m.role,
            content: m.content.length > 2200 ? `${m.content.slice(0, 2200)}\n…（历史消息已截断以防上下文溢出）` : m.content,
        }));
    const messages = [
        { role: 'system', content: CODING_AGENT_SYSTEM_PROMPT },
        ...compactHistory,
        {
            role: 'user',
            content: `${snapshot}${attBlock}\n\n作者说：\n${params.userMessage}`,
        },
    ];
    yield { type: 'phase', text: 'Agent 正在理解需求并规划操作…' };
    const liveQueue = [];
    let finalReply = '';
    let stepCounter = 0;
    const toolExecutor = async (name, args) => {
        stepCounter += 1;
        const label = formatToolLabel(name, args);
        let ok = true;
        let detail = '';
        let fileTarget = '';
        switch (name) {
            case 'read_guide': {
                const res = toolbox.readGuide(String(args.name || '写卡必读'));
                ok = res.ok;
                detail = res.ok ? `已加载《${res.title}》` : res.message;
                liveQueue.push({ type: 'action', cmd: label, target: String(args.name || ''), ok, detail });
                toolbox.actions.push({ id: `a${stepCounter}`, cmd: label, target: String(args.name || ''), ok, detail });
                return res.message;
            }
            case 'create_card': {
                const res = await toolbox.createCard(String(args.cardName || ''), String(args.summary || ''));
                ok = res.ok;
                detail = res.message;
                liveQueue.push({ type: 'action', cmd: label, target: res.worldName || '', ok, detail });
                toolbox.actions.push({ id: `a${stepCounter}`, cmd: label, target: res.worldName || '', ok, detail });
                if (res.ok && res.worldName) {
                    liveQueue.push({ type: 'card_created', worldName: res.worldName, summary: String(args.summary || '') });
                }
                return res.message;
            }
            case 'list_files': {
                const res = await toolbox.listFiles();
                ok = res.ok;
                detail = res.ok ? `共 ${res.count} 份文件` : res.message;
                liveQueue.push({ type: 'action', cmd: label, target: toolbox.worldName || '目录', ok, detail });
                toolbox.actions.push({ id: `a${stepCounter}`, cmd: label, target: toolbox.worldName || '目录', ok, detail });
                return res.message;
            }
            case 'read_file': {
                const p = String(args.path || '');
                const res = await toolbox.readFile(p, Number(args.offset || 0), Number(args.limit || 12000));
                ok = res.ok;
                fileTarget = res.path || p;
                detail = res.ok ? '已读并加锁' : res.message.slice(0, 120);
                liveQueue.push({ type: 'action', cmd: label, target: fileTarget, ok, detail, file: fileTarget });
                toolbox.actions.push({ id: `a${stepCounter}`, cmd: label, target: fileTarget, ok, detail, file: fileTarget });
                return res.message;
            }
            case 'search_files': {
                const q = String(args.query || '');
                const res = await toolbox.searchFiles(q);
                ok = res.ok;
                detail = `命中 ${res.hits} 处`;
                liveQueue.push({ type: 'action', cmd: label, target: q, ok, detail });
                toolbox.actions.push({ id: `a${stepCounter}`, cmd: label, target: q, ok, detail });
                return res.message;
            }
            case 'read_legacy_card': {
                const q = String(args.query || '');
                const res = await toolbox.readLegacyCard(q);
                ok = res.ok;
                detail = res.ok ? '已提取原卡片段' : res.message;
                liveQueue.push({ type: 'action', cmd: label, target: q || '摘要', ok, detail });
                toolbox.actions.push({ id: `a${stepCounter}`, cmd: label, target: q || '摘要', ok, detail });
                return res.message;
            }
            case 'write_file': {
                const p = String(args.path || '');
                const content = String(args.content ?? '');
                const res = await toolbox.writeFile(p, content);
                ok = res.ok;
                fileTarget = res.path || p;
                detail = res.ok ? `${content.length} 字${res.pending ? '（待确认）' : ''}` : res.message.slice(0, 160);
                liveQueue.push({ type: 'action', cmd: label, target: fileTarget, ok, detail, file: fileTarget });
                toolbox.actions.push({ id: `a${stepCounter}`, cmd: label, target: fileTarget, ok, detail, file: fileTarget });
                if (res.ok && res.path) {
                    liveQueue.push({ type: 'file_changed', path: res.path, pending: res.pending });
                }
                return res.message;
            }
            case 'edit_file': {
                const p = String(args.path || '');
                const res = await toolbox.editFile(p, [
                    { oldText: String(args.oldText ?? ''), newText: String(args.newText ?? '') },
                ]);
                ok = res.ok;
                fileTarget = res.path || p;
                detail = res.ok ? `已更新${res.pending ? '（待确认）' : ''}` : res.message.slice(0, 160);
                liveQueue.push({ type: 'action', cmd: label, target: fileTarget, ok, detail, file: fileTarget });
                toolbox.actions.push({ id: `a${stepCounter}`, cmd: label, target: fileTarget, ok, detail, file: fileTarget });
                if (res.ok && res.path) {
                    liveQueue.push({ type: 'file_changed', path: res.path, pending: res.pending });
                }
                return res.message;
            }
            case 'delete_file': {
                const p = String(args.path || '');
                const res = await toolbox.deleteFile(p);
                ok = res.ok;
                fileTarget = res.path || p;
                detail = res.ok ? `已删除${res.pending ? '（待确认）' : ''}` : res.message.slice(0, 160);
                liveQueue.push({ type: 'action', cmd: label, target: fileTarget, ok, detail, file: fileTarget });
                toolbox.actions.push({ id: `a${stepCounter}`, cmd: label, target: fileTarget, ok, detail, file: fileTarget });
                if (res.ok && res.path) {
                    liveQueue.push({ type: 'file_changed', path: res.path, deleted: true, pending: res.pending });
                }
                return res.message;
            }
            case 'update_card_meta': {
                const res = await toolbox.updateCardMeta(String(args.summary || ''), Array.isArray(args.tags) ? args.tags.map(String) : undefined);
                ok = res.ok;
                detail = res.message.slice(0, 120);
                liveQueue.push({ type: 'action', cmd: label, target: '_卡片信息.json', ok, detail, file: '_卡片信息.json' });
                toolbox.actions.push({
                    id: `a${stepCounter}`,
                    cmd: label,
                    target: '_卡片信息.json',
                    ok,
                    detail,
                    file: '_卡片信息.json',
                });
                return res.message;
            }
            case 'run_audit': {
                const res = await toolbox.runAudit();
                ok = res.ok;
                detail = `硬错 ${res.errorCount} · 提醒 ${res.warningCount}`;
                liveQueue.push({ type: 'action', cmd: label, target: toolbox.worldName || '全卡', ok, detail });
                toolbox.actions.push({ id: `a${stepCounter}`, cmd: label, target: toolbox.worldName || '全卡', ok, detail });
                return res.message;
            }
            default:
                return `未知工具：${name}`;
        }
    };
    for await (const ev of runAgent({
        agentId: 'write_card',
        userDirs: params.userDirs,
        userDataRoot: params.userNarramemRoot,
        targetOverride: params.targetOverride,
        messages,
        tools: STUDIO_CODING_TOOLS,
        toolRounds: CODING_AGENT_MAX_ROUNDS,
        toolLabeler: formatToolLabel,
        onToolCall: toolExecutor,
        signal: params.signal,
    })) {
        while (liveQueue.length > 0) {
            yield liveQueue.shift();
        }
        if (ev.type === 'error') {
            yield { type: 'error', message: ev.text };
            return;
        }
        if (ev.type === 'tool') {
            yield { type: 'phase', text: `已完成：${ev.label}，继续推进中…` };
        }
        if (ev.type === 'result') {
            finalReply = (ev.body || '').trim();
        }
    }
    while (liveQueue.length > 0) {
        yield liveQueue.shift();
    }
    const proposals = toolbox.getStagedProposals();
    if (proposals.length > 0) {
        yield { type: 'proposals', items: proposals };
    }
    // 若直接落盘且有改动，记录本轮撤回点并自动无损同步至原生酒馆卡库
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
            : toolbox.changedFiles.length > 0
                ? `已完成 ${toolbox.changedFiles.length} 份文件更新：${toolbox.changedFiles.join('、')}。`
                : '本轮处理完成。');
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
    yield { type: 'reply', text: replyText };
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
        mode: 'agent',
    };
}
//# sourceMappingURL=coding-agent.js.map