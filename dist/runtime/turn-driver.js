/**
 * Original Memory Architecture "Narramem (叙忆)" created by 三明月 (sanmingyue).
 * Three-track concurrent turn orchestration & scribe engine.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { KeyedMutex, mapWithConcurrency } from '@narramem/shared';
import { buildWriterReminders, normalizeVars, parseVarDecl, renderVarsForScribe, renderVarsForWriter, scrubBodySignals, stripDerivedForSave, } from '@narramem/vars-core';
import { buildAlwaysWorldPrefix, matchWorldHits, subUser, } from '@narramem/world-core';
import { assembleWithStPreset, buildOaiBodyTool, extractOaiBody, filterKnowingForWriter, OAI_BODY_TOOL_NAME, packOaiPseudoJson, pickRelevantMemories, REGEX_PLACEMENT, runRegexScripts, scrubBodyNotes, scrubForStorage, } from '@narramem/prompt-core';
import { annotateSceneDateTable, inputHasMeta, keepOnlyBlocks, parseStaleSlices, planSoloScribeSlices, } from '@narramem/scribe-core';
import { exists, readJsonSafe, readTextSafe, writeAtomic, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { runAgent } from '../gateway/run-agent.js';
import { readEngineConfig } from '../gateway/st-bridge.js';
import { renderDreamForWriter } from '../lifecycle/dream.js';
import { readCardMeta, readSaveConfig, scanWorldCardFiles } from '../world/world-service.js';
import { RunBuffer } from './run-buffer.js';
import { collectManagedRegexScripts, readUserScripts } from './extensions-store.js';
import { runOutboundMessageScripts } from './outbound-script-runner.js';
import { formatUserPersonaBlock, resolveSaveUserPersona } from './persona-store.js';
import { landAll, readPresentNames, readSceneMeta, readSceneNow } from './scribe-lander.js';
import { appendLedger, backupVarsBeforeSignal, clearScribeRunning, clearStale, dropVersions, listTurnNumbers, listVersions, markScribeRunning, markStale, nextTurnNumber, padTurn, readTurnTier, pickVersion, readStaleQueue, recoverInterruptedScribe, restoreState, saveVersion, snapState, turnBodyPath, turnInputPath, turnNarrPath, } from './snapshot-manager.js';
const DEFAULT_WRITER_SYSTEM = `你是叙忆（Narramem）的沉浸式小说写手。
严格规则：
1. 绝不抢写玩家角色的台词、心理活动、决定或高潮，留给玩家自己演；
2. 严格承接 <场景>、<时间线>、<变量> 与在场角色当前状态，不吃设定、不复述上轮末尾；
3. 首行用反引号给出时空栏：\`地点 · YYYY年M月D日 · 星期X · HH:MM\`；
4. 禁止 AI 八股总结、说教或跳时间收尾。`;
const DEFAULT_SCRIBE_SYSTEM = `你是叙忆（Narramem）的后台客观记录员（誊录者）。
只做客观记录与档案维护，严禁写正文，严禁杜撰未发生的事件。
严格使用顶格【块名】输出，字段名必须来自以下标准白名单：
- 【时间线】时间 / 地点 / 在场 / 参与 / 事件 / 因 / 果
- 【场景】时间 / 地点 / 在场 / 现在 / 各人
- 【日期表】事件 | 日期
- 【知情】谁 | 知道什么 | 怎么知道 | 把握
- 【连锁】事件链与结束标记
- 【变量】每行一条 变量名: 值 或 +n/-n 或 册路径
- 【角色·角色真实姓名】（例：【角色·林晚】，只写角色名本身，不要写“名：”前缀）此刻 / 对他 / 放不下 / 已经答过 / 这轮怎么表达 / 关系网 / 记忆速查 / 记忆详细
- 【新出场】新出现的未建卡人物`;
async function readRecentTurns(saveDir, currentTurn, keep = 2, promptRegex = [], macros = {}) {
    const nums = (await listTurnNumbers(saveDir)).filter((n) => n < currentTurn).slice(-keep);
    const out = [];
    for (let i = 0; i < nums.length; i++) {
        const n = nums[i];
        const depthFromEnd = nums.length - i;
        const rawU = (await readTextSafe(turnInputPath(saveDir, n))).trim();
        const rawA = (await readTextSafe(turnBodyPath(saveDir, n))).trim();
        const u = promptRegex.length > 0 && rawU
            ? runRegexScripts(rawU, promptRegex, {
                placement: REGEX_PLACEMENT.USER_INPUT,
                depth: depthFromEnd,
                user: macros.user,
                char: macros.char,
                mode: 'prompt',
            }).output.trim()
            : rawU;
        let a = rawA ? scrubBodyNotes(rawA) : '';
        if (promptRegex.length > 0 && a) {
            a = runRegexScripts(a, promptRegex, {
                placement: REGEX_PLACEMENT.AI_OUTPUT,
                depth: depthFromEnd,
                user: macros.user,
                char: macros.char,
                mode: 'prompt',
            }).output.trim();
        }
        if (u || a)
            out.push({ userInput: u, assistantBody: a });
    }
    return out;
}
async function readWorldVarSchema(worldDir) {
    const cards = await scanWorldCardFiles(worldDir);
    const varCard = cards.find((c) => c.type === '变量');
    if (!varCard)
        return null;
    const raw = await readTextSafe(path.join(worldDir, varCard.relPath));
    return parseVarDecl(raw);
}
async function listArchiveCharNames(saveDir) {
    const dir = path.join(saveDir, 'characters');
    if (!(await exists(dir)))
        return [];
    const entries = await fs.readdir(dir);
    return entries.filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/i, ''));
}
async function buildDynamicWriterFeed(opts) {
    const cards = await scanWorldCardFiles(opts.worldDir);
    const cardMeta = await readCardMeta(opts.worldDir);
    const worldStaticPrefix = buildAlwaysWorldPrefix(cards, opts.userRole);
    const sceneNow = await readSceneNow(opts.saveDir);
    const sceneMeta = await readSceneMeta(opts.saveDir);
    const presentNames = await readPresentNames(opts.saveDir);
    const schema = await readWorldVarSchema(opts.worldDir);
    let varState = {};
    let varVisibleText = '';
    let varSecretText = '';
    if (schema) {
        const rawVars = await readJsonSafe(path.join(opts.saveDir, '变量.json'), {});
        varState = normalizeVars(schema, rawVars, sceneMeta);
        const rendered = renderVarsForWriter(schema, varState, presentNames);
        varVisibleText = rendered.visibleText;
        varSecretText = rendered.secretText;
    }
    // 双轨世界书命中
    const { hits } = matchWorldHits(cards, `${opts.inputText}\n${sceneNow}`, varState, opts.tier);
    const seenWorldFiles = hits.map((h) => h.relPath);
    // 玩家身份卡（本局人设快照 / 叙忆身份卡库 / ST 原版人设）+ 梦呓（过滤掉「｜不要」墓碑行与说明头部）
    const [dreamMd, resolvedPersona] = await Promise.all([
        renderDreamForWriter(opts.saveDir).then((s) => s.trim()),
        resolveSaveUserPersona({
            saveDir: opts.saveDir,
            userNarramemRoot: opts.userNarramemRoot,
            userDirs: opts.userDirs,
            userRole: opts.userRole,
            roleSource: opts.roleSource,
        }),
    ]);
    const personaWithDream = formatUserPersonaBlock(resolvedPersona, dreamMd);
    // 拼 <本局> 动态喂料
    const blocks = [];
    const addBlock = (tag, body) => {
        const t = body.trim();
        if (t)
            blocks.push(`<${tag}>\n${t}\n</${tag}>`);
    };
    if (inputHasMeta(opts.inputText)) {
        addBlock('元指令', await readTextSafe(path.join(opts.saveDir, '元指令.md')));
    }
    const sceneFull = await readTextSafe(path.join(opts.saveDir, 'scene.md'));
    addBlock('场景', annotateSceneDateTable(sceneFull, sceneMeta.date || ''));
    addBlock('旁白', opts.narr || (await readTextSafe(turnNarrPath(opts.saveDir, opts.turn))));
    addBlock('变量', subUser(varVisibleText, opts.userRole));
    addBlock('暗账', subUser(varSecretText, opts.userRole));
    addBlock('连锁', await readTextSafe(path.join(opts.saveDir, '连锁.md')));
    const knowingRaw = await readTextSafe(path.join(opts.saveDir, '知情.md'));
    addBlock('知情', filterKnowingForWriter(knowingRaw, presentNames, opts.inputText, 40));
    addBlock('待确认', await readTextSafe(path.join(opts.saveDir, 'pending.md')));
    // 时间线（保留全部压缩区间摘要 + 开场 T000 + 最近 15 轮单轮，避免区间摘要被字典序 slice 切丢）
    const tlDir = path.join(opts.saveDir, 'timeline');
    if (await exists(tlDir)) {
        const tlFiles = (await fs.readdir(tlDir)).filter((f) => f.endsWith('.md')).sort();
        const rangeFiles = tlFiles.filter((f) => !/^T\d+\.md$/i.test(f));
        const singleFiles = tlFiles.filter((f) => /^T\d+\.md$/i.test(f));
        const t0 = singleFiles.filter((f) => /^T0+\.md$/i.test(f));
        const nonZeroSingles = singleFiles.filter((f) => !/^T0+\.md$/i.test(f)).slice(-15);
        const orderedTl = [...t0, ...rangeFiles, ...nonZeroSingles];
        const tlChunks = [];
        for (const f of orderedTl) {
            tlChunks.push(await readTextSafe(path.join(tlDir, f)));
        }
        addBlock('时间线', tlChunks.join('\n\n'));
    }
    // 在场角色人设 + 设计师「样子」 + 程序挑记忆
    const charChunks = [];
    const memChunks = [];
    for (const name of presentNames) {
        if (name === opts.userRole)
            continue;
        const cardText = await readTextSafe(path.join(opts.saveDir, 'characters', `${name}.md`));
        const lookObj = await readJsonSafe(path.join(opts.saveDir, '外观', `${name}.json`), {});
        const lookLine = typeof lookObj['样子'] === 'string' && lookObj['样子'] ? `\n此刻样子：${lookObj['样子']}` : '';
        if (cardText.trim())
            charChunks.push(`### ${name}${lookLine}\n${cardText.trim()}`);
        // 程序挑记忆
        const memRaw = await readTextSafe(path.join(opts.saveDir, '记忆', `${name}.md`));
        if (memRaw.trim()) {
            const sections = memRaw.split(/\n(?=##\s+T\d+)/).map((s, idx) => {
                const lines = s.trim().split(/\r?\n/);
                const id = (lines[0] || `M${idx}`).replace(/^##\s*/, '').trim();
                const detail = lines.slice(1).join('\n').trim();
                return { id, summary: detail.slice(0, 40), detail };
            });
            const picked = pickRelevantMemories(sections, `${opts.inputText}\n${sceneNow}`, 2, 5);
            if (picked.length > 0) {
                memChunks.push(`### ${name} 的相关记忆\n${picked.map((p) => `[${p.id}] ${p.detail}`).join('\n')}`);
            }
        }
    }
    addBlock('人设', charChunks.join('\n\n'));
    addBlock('记忆', memChunks.join('\n\n'));
    if (hits.length > 0) {
        const hitText = hits
            .map((h) => `### ${subUser(h.name, opts.userRole)}\n${subUser(h.staticBody, opts.userRole)}`)
            .join('\n\n');
        addBlock('世界书', hitText);
    }
    if (opts.tier >= 2) {
        addBlock('性爱现场', await readTextSafe(path.join(opts.saveDir, '性爱', '当前.md')));
    }
    const reminderText = subUser(buildWriterReminders(cardMeta['写手提醒'] || [], varState), opts.userRole);
    const turnMeta = [`编号：${padTurn(opts.turn)}｜档位：${opts.tier}`];
    if (opts.note)
        turnMeta.push(`备注：${opts.note}`);
    if (opts.redoAsk)
        turnMeta.push(`修改要求：${opts.redoAsk}`);
    if (reminderText)
        turnMeta.push(`提醒：${reminderText}`);
    addBlock('这一轮', turnMeta.join('\n'));
    return {
        worldStaticPrefix,
        personaWithDream,
        dynamicFeed: `<本局>\n${blocks.join('\n\n')}\n</本局>`,
        seenWorldFiles,
        presentNames,
    };
}
function buildRecallTools() {
    return [
        {
            type: 'function',
            function: {
                name: 'read_turn',
                description: '翻回指定轮次的正文原件（例如 turn=3）。',
                parameters: { type: 'object', properties: { turn: { type: 'integer' } }, required: ['turn'] },
            },
        },
        {
            type: 'function',
            function: {
                name: 'find_in_bodies',
                description: '在历史正文中按关键词检索相关片段。',
                parameters: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] },
            },
        },
    ];
}
export class TurnOrchestrator {
    eventBus;
    mutex = new KeyedMutex();
    activeRuns = new Map();
    stateTasks = new Map();
    constructor(eventBus) {
        this.eventBus = eventBus;
    }
    getRun(saveKey) {
        return this.activeRuns.get(saveKey);
    }
    stopWriter(saveKey) {
        const run = this.activeRuns.get(saveKey);
        if (!run || run.isFinished)
            return false;
        run.abort();
        return true;
    }
    stopBackground(saveKey) {
        const task = this.stateTasks.get(saveKey);
        if (!task)
            return false;
        task.abort.abort();
        return true;
    }
    async waitStateIdle(saveKey, timeoutMs = 120_000) {
        const task = this.stateTasks.get(saveKey);
        if (!task)
            return;
        await Promise.race([
            task.promise.catch(() => { }),
            new Promise((r) => setTimeout(r, timeoutMs)),
        ]);
    }
    /**
     * 后台轨 1：并发分工叙忆与单锁原子落盘（支持局部补算 `onlySliceNames`）。
     */
    async runScribeForTurn(opts) {
        const isPartialRetry = Boolean(opts.onlySliceNames && opts.onlySliceNames.length > 0);
        const rawBodyText = await readTextSafe(turnBodyPath(opts.saveDir, opts.turn));
        const bodyText = scrubBodyNotes(rawBodyText) || rawBodyText;
        const inputText = await readTextSafe(turnInputPath(opts.saveDir, opts.turn));
        const rawPrevBody = opts.turn > 1 ? await readTextSafe(turnBodyPath(opts.saveDir, opts.turn - 1)) : '';
        const prevBodyText = rawPrevBody ? scrubBodyNotes(rawPrevBody) || rawPrevBody : '';
        // 拍干净快照（仅非局部补算时拍摄，防止覆盖干净态）
        if (!isPartialRetry) {
            await this.mutex.runExclusive(opts.saveKey, async () => {
                await markScribeRunning(opts.saveDir, opts.turn);
                await snapState(opts.saveDir, opts.turn);
            });
        }
        const schema = await readWorldVarSchema(opts.worldDir);
        const hasVars = Boolean(schema && schema.groups.some((g) => g.fields.length > 0));
        const allChars = await listArchiveCharNames(opts.saveDir);
        const appearedNpcs = allChars.filter((n) => n !== opts.userRole && bodyText.includes(n));
        const slices = planSoloScribeSlices({
            hasVars,
            tier: opts.tier,
            appearedNpcNames: appearedNpcs,
            onlySliceNames: opts.onlySliceNames,
        });
        const sceneNow = await readSceneNow(opts.saveDir);
        const sceneMeta = await readSceneMeta(opts.saveDir);
        const present = await readPresentNames(opts.saveDir);
        let varTail = '';
        if (schema) {
            const curRaw = await readJsonSafe(path.join(opts.saveDir, '变量.json'), {});
            varTail = renderVarsForScribe(schema, normalizeVars(schema, curRaw, sceneMeta), present);
        }
        // 按用户配置的后台并发上限执行所有叙忆分片（默认 4，可在设置 1~8 自由调整，配合多 Key 轮询防 429）
        const engCfg = await readEngineConfig(opts.userNarramemRoot).catch(() => ({
            slots: {},
            endpoints: [],
            concurrency: { scribe: 4 },
        }));
        const scribeConcurrency = Math.max(1, Math.min(8, Number(engCfg.concurrency?.scribe || 4)));
        const results = await mapWithConcurrency(slices, scribeConcurrency, async (slice) => {
            const feedParts = [
                `本轮编号：${padTurn(opts.turn)}｜玩家角色：${opts.userRole}`,
                `<本轮输入>\n${inputText}\n</本轮输入>`,
                `<本轮正文>\n${bodyText}\n</本轮正文>`,
                prevBodyText ? `<上轮正文>\n${prevBodyText.slice(-1200)}\n</上轮正文>` : '',
                sceneNow ? `<当前场景>\n${sceneNow}\n</当前场景>` : '',
                slice.name === '记数' && varTail ? `<变量规矩与当前值>\n${varTail}\n</变量规矩与当前值>` : '',
                `\n【本份职责】\n${slice.instruction}\n其余的块一个字都不写。`,
            ].filter(Boolean);
            const msgs = [
                { role: 'system', content: DEFAULT_SCRIBE_SYSTEM },
                { role: 'user', content: feedParts.join('\n\n') },
            ];
            let outText = '';
            let errMsg = '';
            for await (const ev of runAgent({
                agentId: 'state',
                userDirs: opts.userDirs,
                userDataRoot: opts.userNarramemRoot,
                targetOverride: opts.scribeTargetOverride,
                messages: msgs,
                toolRounds: 0,
                signal: opts.signal,
            })) {
                if (ev.type === 'error')
                    errMsg = ev.text;
                if (ev.type === 'result')
                    outText = ev.body;
            }
            if (errMsg || !outText.trim()) {
                return { slice, text: '', error: errMsg || '叙忆分片返回空内容' };
            }
            const filtered = keepOnlyBlocks(outText, slice.allow, slice.deny);
            return { slice, text: filtered, error: '' };
        });
        const failedSlices = results.filter((r) => Boolean(r.error)).map((r) => r.slice.name);
        const mergedBlocksText = results.map((r) => r.text).filter(Boolean).join('\n\n');
        let landed = [];
        let warnings = [];
        await this.mutex.runExclusive(opts.saveKey, async () => {
            if (mergedBlocksText.trim()) {
                const landRes = await landAll(opts.saveDir, opts.turn, mergedBlocksText, {
                    userRole: opts.userRole,
                    worldDir: opts.worldDir,
                });
                landed = landRes.landed;
                warnings = landRes.warnings;
            }
            if (failedSlices.length === 0) {
                await clearStale(opts.saveDir, opts.turn);
            }
            else {
                await markStale(opts.saveDir, opts.turn, `叙忆分片未完成｜缺:${failedSlices.join(',')}`);
            }
            await clearScribeRunning(opts.saveDir);
            await appendLedger(opts.saveDir, '状态账.jsonl', {
                turn: opts.turn,
                slices: slices.map((s) => s.name),
                failedSlices,
                landed,
                ...(warnings.length > 0 ? { warnings } : {}),
            });
        });
        if (failedSlices.length === 0) {
            this.eventBus.emit('state:landed', {
                userHandle: opts.userHandle,
                saveId: path.basename(opts.saveDir),
                turn: opts.turn,
                tier: opts.tier,
                seenWorldFiles: opts.seenWorldFiles,
                saveDir: opts.saveDir,
                worldDir: opts.worldDir,
                userRole: opts.userRole,
                userNarramemRoot: opts.userNarramemRoot,
                userDirs: opts.userDirs,
            });
        }
        return { landed, failedSlices };
    }
    /**
     * 发起单轮完整执行（创建 RunBuffer 后台运行，返回 RunBuffer 供 HTTP NDJSON 订阅）。
     */
    startTurn(params) {
        const saveKey = `${params.userHandle}::${params.saveId}`;
        const existing = this.activeRuns.get(saveKey);
        if (existing && !existing.isFinished) {
            existing.abort();
        }
        const run = new RunBuffer(`run_${Date.now().toString(36)}`, saveKey);
        this.activeRuns.set(saveKey, run);
        void this.executeDrive(run, saveKey, params);
        return run;
    }
    async executeDrive(run, saveKey, params) {
        const saveDir = path.join(params.userNarramemRoot, 'saves', params.saveId);
        try {
            const cfg = await readSaveConfig(saveDir);
            const worldDir = path.join(params.userNarramemRoot, 'worlds', cfg.worldBook);
            // 1. 等上轮叙忆主轨收尾（若 redo 同轮则直接掐掉不等）
            const pendingState = this.stateTasks.get(saveKey);
            if (pendingState) {
                if (params.redoTurn && pendingState.turn === params.redoTurn) {
                    run.push({ type: 'phase', text: '取消上一版过期叙忆，立即重写' });
                    pendingState.abort.abort();
                    this.eventBus.emit('turn:redo', {
                        userHandle: params.userHandle,
                        saveId: params.saveId,
                        turn: params.redoTurn,
                    });
                }
                else {
                    run.push({ type: 'phase', text: '等待上一轮叙忆落盘…' });
                    await this.waitStateIdle(saveKey, 120_000);
                }
            }
            // 2. 收拾半截叙忆 & 补算欠账（最多补 2 轮防中转挂掉死循环）
            await recoverInterruptedScribe(saveDir);
            for (let fixAttempt = 0; fixAttempt < 2; fixAttempt++) {
                const staleList = await readStaleQueue(saveDir);
                const first = staleList[0];
                if (!first || (params.redoTurn && first.turn === params.redoTurn))
                    break;
                const missingSlices = parseStaleSlices(first.why);
                run.push({ type: 'phase', text: `补算 ${padTurn(first.turn)} 状态（${first.why}）` });
                const latestTurn = Math.max(...(await listTurnNumbers(saveDir)), first.turn);
                if (missingSlices.length === 0 && first.turn >= latestTurn) {
                    await this.mutex.runExclusive(saveKey, () => restoreState(saveDir, first.turn));
                }
                const originalTier = (await readTurnTier(saveDir, first.turn)) || (params.tier ?? 1);
                const fixed = await this.runScribeForTurn({
                    saveKey,
                    saveDir,
                    worldDir,
                    userHandle: params.userHandle,
                    userNarramemRoot: params.userNarramemRoot,
                    userDirs: params.userDirs,
                    turn: first.turn,
                    tier: originalTier,
                    userRole: cfg.userRole,
                    seenWorldFiles: [],
                    onlySliceNames: missingSlices.length > 0 ? missingSlices : undefined,
                    signal: run.signal,
                    scribeTargetOverride: params.scribeTargetOverride,
                });
                if (fixed.failedSlices.length > 0)
                    break;
            }
            // 3. 确定轮号与输入（处理 redo vs 新轮）
            let turn;
            let inputText = params.inputText.trim();
            if (params.redoTurn) {
                turn = params.redoTurn;
                await clearStale(saveDir, turn);
                await this.mutex.runExclusive(saveKey, () => restoreState(saveDir, turn));
                const oldInput = (await readTextSafe(turnInputPath(saveDir, turn))).trim();
                if (!inputText) {
                    inputText = oldInput;
                }
                else if (inputText !== oldInput) {
                    await writeAtomic(turnInputPath(saveDir, turn), inputText + '\n');
                    await dropVersions(saveDir, turn);
                }
            }
            else {
                turn = await nextTurnNumber(saveDir);
                await writeAtomic(turnInputPath(saveDir, turn), inputText + '\n');
            }
            if (params.narr) {
                await writeAtomic(turnNarrPath(saveDir, turn), params.narr.trim() + '\n');
            }
            const tier = params.tier ?? 1;
            run.push({
                type: 'start',
                turn,
                model: params.writerTargetOverride?.model || 'auto',
                source: params.writerTargetOverride?.source || 'st',
                tier,
                redo: Boolean(params.redoTurn),
            });
            // 4. 组装双模式提示词（模式 A：玩家自带 ST 预设槽位接管；模式 B：叙忆原生满血模式）
            const feed = await buildDynamicWriterFeed({
                saveDir,
                worldDir,
                userNarramemRoot: params.userNarramemRoot,
                userDirs: params.userDirs,
                turn,
                userRole: cfg.userRole,
                roleSource: cfg.roleSource,
                inputText,
                tier,
                note: params.note,
                redoAsk: params.redoAsk,
                narr: params.narr,
            });
            const presetCfg = params.presetConfig || { mode: 'narramem-native' };
            const managedRegex = await collectManagedRegexScripts({
                userRoot: params.userNarramemRoot,
                userDirs: params.userDirs,
                preset: presetCfg.stPreset,
                presetName: presetCfg.presetName,
                worldDir,
                worldName: cfg.worldBook,
            }).catch(() => []);
            const macros = { user: cfg.userRole, char: feed.presentNames[0] || cfg.worldBook };
            const recentTurns = await readRecentTurns(saveDir, turn, presetCfg.recentTurnsKeep ?? 2, managedRegex, macros);
            const effectiveUserInput = managedRegex.length > 0
                ? runRegexScripts(inputText, managedRegex, {
                    placement: REGEX_PLACEMENT.USER_INPUT,
                    depth: 0,
                    user: macros.user,
                    char: macros.char,
                    mode: 'prompt',
                }).output.trim() || inputText
                : inputText;
            const slots = {
                worldStaticPrefix: feed.worldStaticPrefix,
                personaWithDream: feed.personaWithDream,
                recentTurns,
                dynamicSituationFeed: feed.dynamicFeed,
                currentUserInput: effectiveUserInput,
                macros,
            };
            let messages;
            let sampling;
            // 玩家 ST 预设默认不强塞 tools（防破坏尾部 assistant Prefill 破限），仅内置 Agent 预设或显式开启时挂载
            const useTools = presetCfg.mode === 'st-preset'
                ? presetCfg.enableRecallTools === true
                : presetCfg.enableRecallTools !== false;
            let tools = useTools ? buildRecallTools() : undefined;
            let deliverToolName;
            if (presetCfg.mode === 'st-preset' && presetCfg.stPreset) {
                const assembled = assembleWithStPreset(presetCfg.stPreset, slots, {
                    mutedIdentifiers: presetCfg.mutedIdentifiers,
                    unmutedIdentifiers: presetCfg.unmutedIdentifiers,
                    enabledOverrides: presetCfg.enabledOverrides,
                    samplingOverrides: presetCfg.samplingOverrides,
                    autoMuteConflicts: presetCfg.autoMuteConflicts,
                    postProcessing: presetCfg.postProcessing || 'auto',
                });
                messages = assembled.messages;
                sampling = assembled.sampling;
                if (presetCfg.useTurnBodyTool) {
                    tools = [...(tools || []), ...buildOaiBodyTool()];
                    deliverToolName = OAI_BODY_TOOL_NAME;
                }
            }
            else {
                const rawMsgs = [
                    { role: 'system', content: `${DEFAULT_WRITER_SYSTEM}\n\n${feed.worldStaticPrefix}\n\n${feed.personaWithDream}` },
                    ...recentTurns.flatMap((t) => [
                        ...(t.userInput ? [{ role: 'user', content: t.userInput }] : []),
                        ...(t.assistantBody ? [{ role: 'assistant', content: t.assistantBody }] : []),
                    ]),
                    { role: 'user', content: `${feed.dynamicFeed}\n\n${effectiveUserInput}` },
                ];
                messages = presetCfg.usePseudoJson ? packOaiPseudoJson(rawMsgs, 'writer') : rawMsgs;
                if (presetCfg.useTurnBodyTool) {
                    tools = [...(tools || []), ...buildOaiBodyTool()];
                    deliverToolName = OAI_BODY_TOOL_NAME;
                }
            }
            // 4b. 执行用户启用的 `outbound-messages` 沙箱脚本（允许预设作者编写自定义 NoAss / ChatSquash / 破限包装）
            const userScripts = await readUserScripts(params.userNarramemRoot).catch(() => []);
            if (userScripts.some((s) => s.enabled && s.hook === 'outbound-messages')) {
                const curVarsObj = await readJsonSafe(path.join(saveDir, '变量.json'), {});
                const outRun = runOutboundMessageScripts(userScripts, {
                    messages: messages.map((m) => ({
                        role: (m.role === 'system' || m.role === 'assistant' ? m.role : 'user'),
                        content: typeof m.content === 'string' ? m.content : '',
                    })),
                    model: params.writerTargetOverride?.model || '',
                    presetName: presetCfg.presetName || '',
                    user: macros.user,
                    char: macros.char,
                    tier,
                    vars: curVarsObj,
                    sampling: (sampling || {}),
                });
                messages = outRun.messages;
                if (outRun.stop && outRun.stop.length > 0) {
                    sampling = { ...(sampling || {}), stop: outRun.stop };
                }
            }
            // 5. 调唯一 M02.runAgent 入口（含写手回想工具）
            let resultBody = '';
            let stopDiagnosis = '';
            let elapsedMs = 0;
            let usedModel = '';
            for await (const ev of runAgent({
                agentId: 'writer',
                userDirs: params.userDirs,
                userDataRoot: params.userNarramemRoot,
                targetOverride: params.writerTargetOverride,
                messages,
                tools,
                deliverToolName,
                sampling,
                signal: run.signal,
                onToolCall: async (name, args) => {
                    if (name === 'read_turn') {
                        const n = Number(args.turn || 0);
                        return (await readTextSafe(turnBodyPath(saveDir, n))) || `找不到 ${padTurn(n)}`;
                    }
                    if (name === 'find_in_bodies') {
                        const word = String(args.word || '').trim();
                        const nums = await listTurnNumbers(saveDir);
                        const hits = [];
                        for (const n of nums.slice(-30)) {
                            const txt = await readTextSafe(turnBodyPath(saveDir, n));
                            if (word && txt.includes(word)) {
                                const idx = txt.indexOf(word);
                                hits.push(`${padTurn(n)}：…${txt.slice(Math.max(0, idx - 40), idx + 80)}…`);
                            }
                        }
                        return hits.slice(0, 5).join('\n') || `未找到「${word}」`;
                    }
                    return '未知工具';
                },
                toolLabeler: (name, args) => name === 'read_turn' ? `翻回 ${padTurn(Number(args.turn || 0))} 的正文` : `在正文里找「${args.word || ''}」`,
            })) {
                if (ev.type === 'think')
                    run.push({ type: 'think', text: ev.text });
                else if (ev.type === 'delta')
                    run.push({ type: 'delta', text: ev.text });
                else if (ev.type === 'tool')
                    run.push({ type: 'tool', name: ev.name, label: ev.label });
                else if (ev.type === 'error')
                    run.push({ type: 'error', message: ev.text });
                else if (ev.type === 'result') {
                    const extracted = extractOaiBody(ev.rawContent, ev.toolCalls);
                    // 落盘保留原始美化标签（<thinking>/<details>/剧情选项/剧场），供前端最新一楼跑玩家全量正则；
                    // 喂叙忆后台和下轮历史时才走 scrubBodyNotes 清洗。
                    resultBody = scrubForStorage(extracted.body);
                    stopDiagnosis = ev.stopDiagnosis || (extracted.truncated ? '正文截断在半截' : '');
                    elapsedMs = ev.elapsedMs;
                    usedModel = ev.model;
                }
            }
            // 6. 拒写/空正文恢复原版保护
            if (!resultBody.trim()) {
                const keep = await listVersions(saveDir, turn);
                if (keep.current > 0) {
                    await pickVersion(saveDir, turn, keep.current).catch(() => { });
                }
                run.push({
                    type: 'done',
                    payload: { turn, text: '', refused: true, stopDiagnosis, elapsedMs, versions: keep.list.length, at: keep.current },
                });
                return;
            }
            // 7. 信号前留底 + M04 `洗正文`（赶在叙忆开工之前切变量并洗出信号句！）
            const cardMeta = await readCardMeta(worldDir);
            const schema = await readWorldVarSchema(worldDir);
            let signals = [];
            if (cardMeta['正文样式']?.length) {
                await this.mutex.runExclusive(saveKey, async () => {
                    await backupVarsBeforeSignal(saveDir, turn);
                    const sceneMeta = await readSceneMeta(saveDir);
                    const rawVars = await readJsonSafe(path.join(saveDir, '变量.json'), {});
                    const curVars = schema ? normalizeVars(schema, rawVars, sceneMeta) : {};
                    const scrubbed = scrubBodySignals(cardMeta['正文样式'], resultBody, schema ?? undefined, curVars, sceneMeta);
                    resultBody = scrubbed.cleanText;
                    signals = scrubbed.signals;
                    if (schema && scrubbed.signals.length > 0) {
                        await writeJsonAtomic(path.join(saveDir, '变量.json'), stripDerivedForSave(schema, scrubbed.nextState));
                    }
                });
            }
            // 8. 存版本与正文账本，立刻推 done 给前端
            const verMeta = await saveVersion(saveDir, turn, resultBody + '\n', {
                elapsedMs,
                model: usedModel,
                tier,
                stopDiagnosis,
            });
            await clearStale(saveDir, turn);
            await appendLedger(saveDir, '正文账.jsonl', {
                turn,
                model: usedModel,
                chars: resultBody.length,
                elapsedMs,
                stopDiagnosis,
            });
            run.push({
                type: 'done',
                payload: {
                    turn,
                    text: resultBody,
                    input: inputText,
                    tier,
                    signals,
                    stopDiagnosis,
                    elapsedMs,
                    versions: verMeta.list.length,
                    at: verMeta.current,
                },
            });
            this.eventBus.emit('turn:written', {
                userHandle: params.userHandle,
                saveId: params.saveId,
                turn,
                tier,
                text: resultBody,
            });
            // 9. 截断正文暂不跑叙忆，标待补；完整正文立即起异步轨 1 并发叙忆
            if (stopDiagnosis) {
                await markStale(saveDir, turn, `正文未写完：${stopDiagnosis}`);
                return;
            }
            const scribeAbort = new AbortController();
            const promise = this.runScribeForTurn({
                saveKey,
                saveDir,
                worldDir,
                userHandle: params.userHandle,
                userNarramemRoot: params.userNarramemRoot,
                userDirs: params.userDirs,
                turn,
                tier,
                userRole: cfg.userRole,
                seenWorldFiles: feed.seenWorldFiles,
                signal: scribeAbort.signal,
                scribeTargetOverride: params.scribeTargetOverride,
            })
                .then(() => { })
                .finally(() => {
                if (this.stateTasks.get(saveKey)?.promise === promise) {
                    this.stateTasks.delete(saveKey);
                }
            });
            this.stateTasks.set(saveKey, { turn, promise, abort: scribeAbort });
        }
        catch (err) {
            run.push({ type: 'error', message: err?.message || String(err) });
        }
        finally {
            run.finish(() => {
                if (this.activeRuns.get(saveKey) === run) {
                    this.activeRuns.delete(saveKey);
                }
            });
        }
    }
    /**
     * M09 加写三镜头（hold 停在这儿 / zoom 挑一句展开 / her 换到某人视角）：
     * 走 `lens` 槽位、绝不推进时间、不触动主时间线或叙忆；可选追加至当前楼层末尾。
     */
    startLens(params) {
        const saveKey = `${params.userHandle}::${params.saveId}`;
        const existing = this.activeRuns.get(saveKey);
        if (existing && !existing.isFinished) {
            existing.abort();
        }
        const run = new RunBuffer(`lens_${Date.now().toString(36)}`, saveKey);
        this.activeRuns.set(saveKey, run);
        void this.executeLens(run, saveKey, params);
        return run;
    }
    async executeLens(run, saveKey, params) {
        const saveDir = path.join(params.userNarramemRoot, 'saves', params.saveId);
        try {
            const cfg = await readSaveConfig(saveDir);
            const worldDir = path.join(params.userNarramemRoot, 'worlds', cfg.worldBook);
            const turnBody = (await readTextSafe(turnBodyPath(saveDir, params.turn))).trim();
            if (!turnBody) {
                run.push({ type: 'error', message: `第 ${params.turn} 轮正文为空，无法展开镜头` });
                return;
            }
            const words = Math.min(2500, Math.max(200, Number(params.words || 700)));
            const sceneNow = await readSceneNow(saveDir);
            const cards = await scanWorldCardFiles(worldDir);
            const worldPrefix = buildAlwaysWorldPrefix(cards, cfg.userRole);
            let lensInstruction = '';
            if (params.lensMode === 'hold') {
                lensInstruction = `【停在这儿（Hold）】不要把时间往后推进，紧扣当前这一刻的呼吸、动作细节、光影氛围与潜台词，横向放慢展开约 ${words} 字。`;
            }
            else if (params.lensMode === 'zoom') {
                lensInstruction = `【挑一句展开（Zoom）】请聚焦这句特写：「${(params.quote || '').slice(0, 200)}」，把它前后的细微神情、感官触感与心理暗涌展开约 ${words} 字，时间停在原处不往后跳。`;
            }
            else {
                const who = (params.targetChar || '在场角色').trim();
                lensInstruction = `【换到「${who}」身上（Her POV）】以「${who}」的视角重新感受刚刚发生的这一刻，写她眼中所见、心中所念与未说出口的反应，约 ${words} 字，时间停在原处不推进。`;
            }
            const messages = [
                {
                    role: 'system',
                    content: '你是沉浸式叙事镜头写手。严禁推进时间线或制造新剧情转折，只做细腻的横向质感展开，直接输出正文，不要标题和解释。\n\n' +
                        worldPrefix.slice(0, 4000),
                },
                {
                    role: 'user',
                    content: `<当前场景>\n${sceneNow}\n</当前场景>\n\n` +
                        `<本轮原文（${padTurn(params.turn)}）>\n${turnBody}\n</本轮原文>\n\n` +
                        lensInstruction,
                },
            ];
            run.push({ type: 'phase', text: `加写镜头（${params.lensMode} · ~${words}字）…` });
            let text = '';
            for await (const ev of runAgent({
                agentId: 'lens',
                userDirs: params.userDirs,
                userDataRoot: params.userNarramemRoot,
                targetOverride: params.writerTargetOverride,
                messages,
                toolRounds: 0,
                signal: run.signal,
            })) {
                if (ev.type === 'delta') {
                    text += ev.text;
                    run.push({ type: 'delta', text: ev.text });
                }
                else if (ev.type === 'error') {
                    run.push({ type: 'error', message: ev.text });
                    return;
                }
                else if (ev.type === 'result') {
                    text = scrubBodyNotes(ev.body || text);
                }
            }
            if (params.appendToTurn && text.trim()) {
                const nextFull = `${turnBody}\n\n---\n\n${text.trim()}\n`;
                await writeAtomic(turnBodyPath(saveDir, params.turn), nextFull);
            }
            run.push({
                type: 'done',
                payload: {
                    turn: params.turn,
                    lensMode: params.lensMode,
                    text: text.trim(),
                    appended: Boolean(params.appendToTurn),
                },
            });
        }
        catch (err) {
            run.push({ type: 'error', message: err?.message || String(err) });
        }
        finally {
            run.finish(() => {
                if (this.activeRuns.get(saveKey) === run) {
                    this.activeRuns.delete(saveKey);
                }
            });
        }
    }
    /**
     * 0 Token 提示词组装透视镜（Dry-Run）：
     * 复用与实跑完全一致的喂料与 ST 预设两阶段宏组装逻辑，不调用 LLM，供玩家核验任何第三方预设是否按叙忆逻辑安全运行。
     */
    async previewPrompt(params) {
        const saveDir = path.join(params.userNarramemRoot, 'saves', params.saveId);
        const cfg = await readSaveConfig(saveDir);
        const worldDir = path.join(params.userNarramemRoot, 'worlds', cfg.worldBook);
        const turn = await nextTurnNumber(saveDir);
        const inputText = (params.inputText || '（预览本轮输入占位）').trim();
        const tier = params.tier ?? 1;
        const feed = await buildDynamicWriterFeed({
            saveDir,
            worldDir,
            userNarramemRoot: params.userNarramemRoot,
            userDirs: params.userDirs,
            turn,
            userRole: cfg.userRole,
            roleSource: cfg.roleSource,
            inputText,
            tier,
        });
        const presetCfg = params.presetConfig || { mode: 'narramem-native' };
        const managedRegex = await collectManagedRegexScripts({
            userRoot: params.userNarramemRoot,
            userDirs: params.userDirs,
            preset: presetCfg.stPreset,
            presetName: presetCfg.presetName,
            worldDir,
            worldName: cfg.worldBook,
        }).catch(() => []);
        const macros = { user: cfg.userRole, char: feed.presentNames[0] || cfg.worldBook };
        const recentTurns = await readRecentTurns(saveDir, turn, presetCfg.recentTurnsKeep ?? 2, managedRegex, macros);
        const effectiveUserInput = managedRegex.length > 0
            ? runRegexScripts(inputText, managedRegex, {
                placement: REGEX_PLACEMENT.USER_INPUT,
                depth: 0,
                user: macros.user,
                char: macros.char,
                mode: 'prompt',
            }).output.trim() || inputText
            : inputText;
        const slots = {
            worldStaticPrefix: feed.worldStaticPrefix,
            personaWithDream: feed.personaWithDream,
            recentTurns,
            dynamicSituationFeed: feed.dynamicFeed,
            currentUserInput: effectiveUserInput,
            macros,
        };
        const userScripts = await readUserScripts(params.userNarramemRoot).catch(() => []);
        const hasOutboundScripts = userScripts.some((s) => s.enabled && s.hook === 'outbound-messages');
        const curVarsObj = hasOutboundScripts
            ? await readJsonSafe(path.join(saveDir, '变量.json'), {})
            : {};
        const toSegments = (msgs, sourceLabel) => msgs.map((m, index) => {
            const chars = m.content.length;
            const estTokens = Math.max(1, Math.ceil(chars / 1.8));
            const oneLine = m.content.replace(/\s+/g, ' ').trim();
            return {
                index,
                role: m.role,
                source: sourceLabel,
                label: `${sourceLabel} #${index + 1} (${m.role})`,
                chars,
                estTokens,
                preview: oneLine.length > 140 ? `${oneLine.slice(0, 140)}…` : oneLine,
            };
        });
        if (presetCfg.mode === 'st-preset' && presetCfg.stPreset) {
            const assembled = assembleWithStPreset(presetCfg.stPreset, slots, {
                mutedIdentifiers: presetCfg.mutedIdentifiers,
                unmutedIdentifiers: presetCfg.unmutedIdentifiers,
                enabledOverrides: presetCfg.enabledOverrides,
                samplingOverrides: presetCfg.samplingOverrides,
                autoMuteConflicts: presetCfg.autoMuteConflicts,
                postProcessing: presetCfg.postProcessing || 'auto',
            });
            let finalMsgs = assembled.messages;
            let segments = assembled.segments;
            let appliedOutboundScripts = [];
            let outboundScriptErrors = [];
            if (hasOutboundScripts) {
                const outRun = runOutboundMessageScripts(userScripts, {
                    messages: finalMsgs,
                    model: '',
                    presetName: presetCfg.presetName || '',
                    user: macros.user,
                    char: macros.char,
                    tier,
                    vars: curVarsObj,
                    sampling: (assembled.sampling || {}),
                });
                appliedOutboundScripts = outRun.appliedScripts;
                outboundScriptErrors = outRun.errors;
                if (appliedOutboundScripts.length > 0) {
                    finalMsgs = outRun.messages;
                    segments = toSegments(finalMsgs, `出站脚本(${appliedOutboundScripts.join('+')})`);
                }
            }
            const totalChars = segments.reduce((s, x) => s + x.chars, 0);
            const estTokens = segments.reduce((s, x) => s + x.estTokens, 0);
            return {
                mode: 'st-preset',
                totalMessages: finalMsgs.length,
                totalChars,
                estTokens,
                segments,
                conflicts: assembled.conflicts,
                autoMutedIdentifiers: assembled.autoMutedIdentifiers,
                macroVarsResolved: assembled.macroVarsResolved,
                injectedSlots: assembled.injectedSlots,
                sampling: assembled.sampling,
                appliedOutboundScripts,
                outboundScriptErrors,
            };
        }
        const rawSegments = [
            { role: 'system', source: 'narramem-static', label: '叙忆原生规则 + 静态世界观 + 身份与梦呓', content: `${DEFAULT_WRITER_SYSTEM}\n\n${feed.worldStaticPrefix}\n\n${feed.personaWithDream}` },
            ...recentTurns.flatMap((t, idx) => [
                ...(t.userInput ? [{ role: 'user', source: 'narramem-history', label: `近期对话 #${idx + 1}（玩家）`, content: t.userInput }] : []),
                ...(t.assistantBody ? [{ role: 'assistant', source: 'narramem-history', label: `近期对话 #${idx + 1}（正文）`, content: t.assistantBody }] : []),
            ]),
            { role: 'user', source: 'narramem-dynamic', label: '叙忆动态喂料 <本局>', content: feed.dynamicFeed },
            { role: 'user', source: 'user-input', label: '本轮用户输入', content: effectiveUserInput },
        ];
        let segments = rawSegments.map((m, index) => {
            const chars = m.content.length;
            const estTokens = Math.max(1, Math.ceil(chars / 1.8));
            const oneLine = m.content.replace(/\s+/g, ' ').trim();
            return {
                index,
                role: m.role,
                source: m.source,
                label: m.label,
                chars,
                estTokens,
                preview: oneLine.length > 140 ? `${oneLine.slice(0, 140)}…` : oneLine,
            };
        });
        let appliedOutboundScripts = [];
        let outboundScriptErrors = [];
        if (hasOutboundScripts) {
            const outRun = runOutboundMessageScripts(userScripts, {
                messages: rawSegments.map((m) => ({ role: m.role, content: m.content })),
                model: '',
                presetName: presetCfg.presetName || '',
                user: macros.user,
                char: macros.char,
                tier,
                vars: curVarsObj,
                sampling: {},
            });
            appliedOutboundScripts = outRun.appliedScripts;
            outboundScriptErrors = outRun.errors;
            if (appliedOutboundScripts.length > 0) {
                segments = toSegments(outRun.messages, `出站脚本(${appliedOutboundScripts.join('+')})`);
            }
        }
        return {
            mode: 'narramem-native',
            totalMessages: segments.length,
            totalChars: segments.reduce((s, x) => s + x.chars, 0),
            estTokens: segments.reduce((s, x) => s + x.estTokens, 0),
            segments,
            conflicts: [],
            autoMutedIdentifiers: [],
            macroVarsResolved: {},
            injectedSlots: { worldStatic: true, persona: true, history: true, dynamicFeed: true },
            appliedOutboundScripts,
            outboundScriptErrors,
        };
    }
}
//# sourceMappingURL=turn-driver.js.map