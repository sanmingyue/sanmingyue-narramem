import fs from 'node:fs/promises';
import path from 'node:path';
import { applyScribeVarLines, normalizeVars, parseVarDecl, stripDerivedForSave, } from '@narramem/vars-core';
import { namesIn, splitFront, subUser } from '@narramem/world-core';
import { BED_FIELDS, BED_SCENE_FIELDS, calcDayNumber, cleanDateTableRow, extractClock, extractWeekday, getSection, isBlankValue, parseBlocks, parseDateIso, parseFields, PERSON_FIELDS, SCENE_FIELDS, setSection, TIMELINE_FIELDS, XML_PERSONA_RE, } from '@narramem/scribe-core';
import { ensureDir, exists, readJsonSafe, readTextSafe, writeAtomic, writeJsonAtomic, } from '../kernel/storage-adapter.js';
import { appendLedger, padTurn, turnBodyPath } from './snapshot-manager.js';
const ANSWERED_MAX = 6;
const EXPRESS_MAX = 3;
const META_MAX = 12;
/**
 * 清洗叙忆块标题中的角色名：
 * - 去掉模型误抄的模板前缀（如 `名：林姑娘` / `角色名：林晚`）；
 * - 去掉尾随括号说明（如 `周凛（二师兄，...）` -> `周凛`）；
 * - 去掉非法路径字符并限制最长 24 字符，杜绝 Windows 文件名超长或非法字符报错。
 */
function cleanCharBlockName(raw) {
    return String(raw || '')
        .trim()
        .replace(/^(?:角色名|人物名|姓名|名称|名)[：:]\s*/, '')
        .replace(/[（(][^）)]*[）)]?$/g, '')
        .replace(/^[《「『"'\s<]+|[》」』"'\s>]+$/g, '')
        .replace(/[\\/:*?"<>|]/g, '')
        .trim()
        .slice(0, 24);
}
export async function readSceneMeta(saveDir) {
    const raw = await readTextSafe(path.join(saveDir, 'scene.md'));
    const { meta } = splitFront(raw);
    return {
        day: meta.day ? Number(meta.day) : undefined,
        date: meta.date ? String(meta.date) : undefined,
        weekday: meta.weekday ? String(meta.weekday) : undefined,
        time: meta.time ? String(meta.time) : undefined,
        start: meta.start ? String(meta.start) : undefined,
        location: meta.location ? String(meta.location) : undefined,
    };
}
export async function readSceneNow(saveDir) {
    const raw = await readTextSafe(path.join(saveDir, 'scene.md'));
    return raw.split('## 日期表')[0] ?? raw;
}
export async function readPresentNames(saveDir) {
    const raw = await readTextSafe(path.join(saveDir, 'scene.md'));
    const { meta } = splitFront(raw);
    return namesIn(meta.characters_present);
}
async function loadWorldVarSchema(worldDir) {
    if (!worldDir || !(await exists(worldDir)))
        return null;
    const entries = await fs.readdir(worldDir, { withFileTypes: true });
    for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.md'))
            continue;
        const raw = await fs.readFile(path.join(worldDir, e.name), 'utf8');
        const { meta } = splitFront(raw);
        if (String(meta.type || '').trim() === '变量') {
            return parseVarDecl(raw);
        }
    }
    return null;
}
async function findWorldCharacterStatic(worldDir, charName, userRole) {
    if (!worldDir || !(await exists(worldDir)))
        return '';
    const entries = await fs.readdir(worldDir, { withFileTypes: true });
    for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.md'))
            continue;
        const raw = await fs.readFile(path.join(worldDir, e.name), 'utf8');
        const { meta, body } = splitFront(raw);
        if (String(meta.type || '').trim() !== '角色')
            continue;
        const name = String(meta.name || e.name.replace(/\.md$/i, '')).trim();
        if (name === charName) {
            const staticHalf = body.split(/^##\s+开局\s*$/m)[0]?.trim() || '';
            return subUser(staticHalf, userRole);
        }
    }
    return '';
}
async function landTimeline(saveDir, turn, body) {
    const f = parseFields(body, TIMELINE_FIELDS);
    if (isBlankValue(f['事件']))
        return { label: '', presentFallback: '' };
    const presentList = namesIn(f['在场']);
    const joinedList = namesIn(f['参与']);
    const who = presentList.join(', ');
    const joined = (joinedList.length > 0 ? joinedList : presentList).join(', ');
    const lines = [
        '---',
        `turn: ${String(turn).padStart(3, '0')}`,
        `time: ${f['时间'] || ''}`,
        `location: ${f['地点'] || ''}`,
        `characters: [${who}]`,
        `joined: [${joined}]`,
        '---',
        '',
    ];
    for (const k of ['事件', '因', '果']) {
        if (!isBlankValue(f[k]))
            lines.push(`**${k}**：${f[k]}`, '');
    }
    const p = path.join(saveDir, 'timeline', `${padTurn(turn)}.md`);
    await writeAtomic(p, lines.join('\n').trimEnd() + '\n');
    return { label: `timeline/${padTurn(turn)}.md`, presentFallback: who };
}
async function landScene(saveDir, turn, body, datesBlock, presentFallback) {
    const f = parseFields(body, SCENE_FIELDS);
    const hasScene = !(isBlankValue(f['现在']) && isBlankValue(f['地点']));
    const cleanDateRows = String(datesBlock || '')
        .split(/\r?\n/)
        .map((x) => cleanDateTableRow(x))
        .filter((x) => Boolean(x));
    if (!hasScene && cleanDateRows.length === 0)
        return '';
    const scenePath = path.join(saveDir, 'scene.md');
    const oldText = await readTextSafe(scenePath);
    const { meta: oldMeta } = splitFront(oldText);
    const oldDateTable = getSection(oldText, '日期表');
    const when = (f['时间'] || '').trim();
    let gotIso = parseDateIso(when);
    let firstLine = '';
    if (!gotIso) {
        const turnText = await readTextSafe(turnBodyPath(saveDir, turn));
        firstLine = turnText.trimStart().split(/\r?\n/, 1)[0] || '';
        gotIso = parseDateIso(firstLine) || parseDateIso(String(oldMeta.date || ''));
    }
    const startIso = parseDateIso(String(oldMeta.start || '')) || gotIso;
    const day = calcDayNumber(gotIso, startIso) ?? (oldMeta.day ? Number(oldMeta.day) : null);
    const head = ['---'];
    if (day)
        head.push(`day: ${day}`);
    head.push(`date: ${gotIso || when}`);
    const wk = extractWeekday(when) || extractWeekday(firstLine) || String(oldMeta.weekday || '');
    if (wk)
        head.push(`weekday: ${wk}`);
    head.push(`time: ${extractClock(when) || String(oldMeta.time || '')}`);
    if (startIso)
        head.push(`start: ${startIso}`);
    const usedFallback = isBlankValue(f['在场']) && !isBlankValue(presentFallback);
    const who = namesIn(usedFallback ? presentFallback : f['在场']).join(', ');
    head.push(`location: ${f['地点'] || String(oldMeta.location || '')}`);
    head.push(`characters_present: [${who}]`);
    head.push('---', '');
    let out = hasScene
        ? head.join('\n') + [f['现在'] || '', f['各人'] || ''].filter(Boolean).join('\n').trim() + '\n'
        : (oldText.split('## 日期表')[0]?.trimEnd() || '') + '\n';
    let table = oldDateTable;
    const baseYear = gotIso ? Number.parseInt(gotIso.slice(0, 4), 10) : startIso ? Number.parseInt(startIso.slice(0, 4), 10) : 0;
    for (const { event: evName, dateStr: dStr } of cleanDateRows) {
        if (table.includes(evName))
            continue;
        if (!table)
            table = '| 事件 | 日期 | 第几天 |\n|---|---|---|';
        const dIso = parseDateIso(dStr, baseYear);
        const nth = dIso && startIso ? calcDayNumber(dIso, startIso) : null;
        table += `\n| ${evName} | ${dStr} | ${nth && nth >= 1 ? nth : ''} |`;
    }
    if (table) {
        out = `${out.trimEnd()}\n\n## 日期表\n\n${table.trim()}\n`;
    }
    await writeAtomic(scenePath, out);
    return usedFallback ? 'scene.md（在场漏写，已按时间线兜底）' : 'scene.md';
}
async function landCharacter(saveDir, turn, charName, body, userRole, worldDir) {
    if (!charName || charName === userRole)
        return '';
    const f = parseFields(body, PERSON_FIELDS);
    const charPath = path.join(saveDir, 'characters', `${charName}.md`);
    let doc = await readTextSafe(charPath);
    // 首次建卡自动搬世界书静态人设
    if (!doc.trim()) {
        const fromWorld = await findWorldCharacterStatic(worldDir, charName, userRole);
        doc = fromWorld ? `## 人设\n\n${fromWorld}\n` : '## 人设\n\n';
    }
    // 简写人设槽位（仅当尚未拥有正式四层 XML 人设时追加）
    const personaSec = getSection(doc, '人设');
    if (!XML_PERSONA_RE.test(personaSec)) {
        const slotLines = personaSec ? personaSec.split(/\r?\n/) : [];
        const slotMap = new Map();
        for (const ln of slotLines) {
            const m = /^([^：:]+)[：:]\s*(.*)$/.exec(ln.trim());
            if (m)
                slotMap.set(m[1].trim(), m[2].trim());
        }
        let personaChanged = false;
        for (const k of ['身份', '长相', '说话', '在意', '身体']) {
            if (!isBlankValue(f[k])) {
                slotMap.set(k, f[k]);
                personaChanged = true;
            }
        }
        if (personaChanged) {
            const rebuilt = [...slotMap.entries()].map(([k, v]) => `${k}：${v}`).join('\n');
            doc = setSection(doc, '人设', rebuilt);
        }
    }
    // 动态「当前」节（合并保留未交字段 + 已经答过<=6 + 怎么表达<=3）
    const hasCurrentUpdate = ['此刻', '当前', '对他', '放不下', '已经答过', '这轮怎么表达'].some((k) => !isBlankValue(f[k]));
    if (hasCurrentUpdate) {
        const oldCur = getSection(doc, '当前');
        const oldMap = {};
        const answered = [];
        const express = [];
        let subMode = '';
        for (const ln of oldCur.split(/\r?\n/)) {
            const t = ln.trim();
            if (t === '### 已经答过') {
                subMode = 'answered';
                continue;
            }
            if (t === '### 怎么表达') {
                subMode = 'express';
                continue;
            }
            if (subMode === 'answered' && t.startsWith('- ')) {
                answered.push(t.slice(2).trim());
                continue;
            }
            if (subMode === 'express' && t.startsWith('- ')) {
                express.push(t.slice(2).trim());
                continue;
            }
            const m = /^([^：:]+)[：:]\s*(.*)$/.exec(t);
            if (m)
                oldMap[m[1].trim()] = m[2].trim();
        }
        oldMap['写于'] = padTurn(turn);
        if (!isBlankValue(f['此刻']))
            oldMap['此刻'] = f['此刻'];
        if (!isBlankValue(f['当前']))
            oldMap['此刻'] = f['当前'];
        if (!isBlankValue(f['对他']))
            oldMap['对他'] = f['对他'];
        if (!isBlankValue(f['放不下']))
            oldMap['放不下'] = f['放不下'];
        if (!isBlankValue(f['已经答过'])) {
            for (const item of f['已经答过'].split(/\r?\n/).map((x) => x.replace(/^[-*•]\s+/, '').trim()).filter(Boolean)) {
                if (!answered.includes(item))
                    answered.push(item);
            }
        }
        if (!isBlankValue(f['这轮怎么表达'])) {
            express.push(`${padTurn(turn)}：${f['这轮怎么表达'].trim()}`);
        }
        const curOut = Object.entries(oldMap).map(([k, v]) => `${k}：${v}`);
        if (answered.length > 0) {
            curOut.push('', '### 已经答过', ...answered.slice(-ANSWERED_MAX).map((x) => `- ${x}`));
        }
        if (express.length > 0) {
            curOut.push('', '### 怎么表达', ...express.slice(-EXPRESS_MAX).map((x) => `- ${x}`));
        }
        doc = setSection(doc, '当前', curOut.join('\n'));
    }
    // 关系网（按人名覆写）
    if (!isBlankValue(f['关系网'])) {
        const oldRel = getSection(doc, '关系网');
        const relMap = new Map();
        for (const ln of oldRel.split(/\r?\n/)) {
            const m = /^[-*•]?\s*([^：:]+)[：:]\s*(.*)$/.exec(ln.trim());
            if (m)
                relMap.set(m[1].trim(), m[2].trim());
        }
        for (const ln of f['关系网'].split(/\r?\n/)) {
            const m = /^[-*•]?\s*([^：:]+)[：:]\s*(.*)$/.exec(ln.trim());
            if (m && !isBlankValue(m[2]))
                relMap.set(m[1].trim(), m[2].trim());
        }
        if (relMap.size > 0) {
            doc = setSection(doc, '关系网', [...relMap.entries()].map(([k, v]) => `- ${k}：${v}`).join('\n'));
        }
    }
    // 记忆速查 + 第一人称详细（若仅交详细漏交速查，自动截前 28 字兜底）
    const detailText = !isBlankValue(f['记忆详细']) ? f['记忆详细'].trim() : '';
    let quickLine = !isBlankValue(f['记忆速查']) ? f['记忆速查'].trim() : '';
    if (!quickLine && detailText) {
        quickLine = `${padTurn(turn)}｜${detailText.replace(/\s+/g, ' ').slice(0, 28)}…`;
    }
    if (quickLine) {
        const oldMem = getSection(doc, '记忆');
        const lines = oldMem ? oldMem.split(/\r?\n/).filter(Boolean) : [];
        const entry = quickLine.startsWith('- ') ? quickLine : `- ${quickLine.startsWith('T') ? quickLine : `${padTurn(turn)}｜${quickLine}`}`;
        lines.push(entry);
        doc = setSection(doc, '记忆', lines.join('\n'));
    }
    if (detailText) {
        const memPath = path.join(saveDir, '记忆', `${charName}.md`);
        const prevMem = await readTextSafe(memPath);
        const section = `## ${padTurn(turn)}\n\n${detailText}\n`;
        await writeAtomic(memPath, prevMem.trim() ? `${prevMem.trimEnd()}\n\n${section}` : section);
    }
    await writeAtomic(charPath, doc.trimEnd() + '\n');
    return `characters/${charName}.md`;
}
async function archiveFinishedChains(saveDir) {
    const chainPath = path.join(saveDir, '连锁.md');
    const raw = await readTextSafe(chainPath);
    if (!raw.trim())
        return;
    const blocks = raw.split(/\n(?=###\s+)/);
    const keep = [];
    const archived = [];
    for (const b of blocks) {
        if (/^结束[：:]/m.test(b))
            archived.push(b.trim());
        else if (b.trim())
            keep.push(b.trim());
    }
    if (archived.length > 0) {
        await writeAtomic(chainPath, keep.length > 0 ? keep.join('\n\n') + '\n' : '');
        const origPath = path.join(saveDir, '连锁', '原件.md');
        const oldOrig = await readTextSafe(origPath);
        const merged = [oldOrig.trim(), ...archived].filter(Boolean).join('\n\n') + '\n';
        await writeAtomic(origPath, merged);
    }
}
/**
 * 15 步强顺序落盘核心（零 Token 建档 turn=0 与每轮叙忆并发合并共用此唯一入口）。
 * 调用方必须已持有 `ArchiveLock`！
 */
export async function landAll(saveDir, turn, rawBlocksText, opts) {
    const blocks = parseBlocks(rawBlocksText);
    const landed = [];
    const warnings = [];
    // 1. 【新出场】优先预建基础档案
    for (const body of blocks['新出场'] || []) {
        if (isBlankValue(body))
            continue;
        for (const ln of body.split(/\r?\n/)) {
            const cleanedLine = ln.trim().replace(/^[-*•]\s*/, '');
            if (!cleanedLine)
                continue;
            // 支持「周凛：二师兄」和「周凛（二师兄，...）」两种格式，避免把括号说明当文件名
            const m = /^([^\s：:（(]+)(?:[：:]\s*(.*)|[（(]([^）)]*)[）)]?\s*(.*))?$/.exec(cleanedLine);
            if (!m)
                continue;
            const name = cleanCharBlockName(m[1] || '');
            const desc = (m[2] || [m[3], m[4]].filter(Boolean).join(' ')).trim();
            if (isBlankValue(name) || name === opts.userRole)
                continue;
            const charPath = path.join(saveDir, 'characters', `${name}.md`);
            if (!(await exists(charPath))) {
                const res = await landCharacter(saveDir, turn, name, desc ? `身份：${desc}` : '', opts.userRole, opts.worldDir);
                if (res)
                    landed.push(res);
            }
        }
    }
    // 2. 【时间线】
    let presentFallback = '';
    for (const body of blocks['时间线'] || []) {
        const tl = await landTimeline(saveDir, turn, body);
        if (tl.label)
            landed.push(tl.label);
        if (tl.presentFallback)
            presentFallback = tl.presentFallback;
    }
    // 3. 【场景】+【日期表】
    const sceneBodies = blocks['场景'] || [];
    const datesBodies = blocks['日期表'] || [];
    if (sceneBodies.length > 0 || datesBodies.length > 0) {
        const label = await landScene(saveDir, turn, sceneBodies[sceneBodies.length - 1] || '', datesBodies.join('\n'), presentFallback);
        if (label)
            landed.push(label);
    }
    // 4. 【性爱现场】
    for (const body of blocks['性爱现场'] || []) {
        const bedNowPath = path.join(saveDir, '性爱', '当前.md');
        if (isBlankValue(body))
            continue;
        const f = parseFields(body, BED_SCENE_FIELDS);
        if ((f['阶段'] || '').includes('结束')) {
            await fs.unlink(bedNowPath).catch(() => { });
            landed.push('性爱/当前.md（已撤）');
        }
        else {
            const lines = Object.entries(f).map(([k, v]) => `${k}：${v}`);
            if (lines.length > 0) {
                await writeAtomic(bedNowPath, lines.join('\n') + '\n');
                landed.push('性爱/当前.md');
            }
        }
    }
    // 5. 【知情】
    for (const body of blocks['知情'] || []) {
        if (isBlankValue(body))
            continue;
        const knowPath = path.join(saveDir, '知情.md');
        const old = await readTextSafe(knowPath);
        const addedRows = body
            .split(/\r?\n/)
            .map((x) => x.trim())
            .filter((x) => x.includes('|') && !x.startsWith(`| ${opts.userRole}`) && !x.startsWith(`${opts.userRole}|`));
        if (addedRows.length > 0) {
            const header = old.trim() ? old.trimEnd() : '## 知道\n\n| 谁 | 知道什么 | 怎么知道 | 把握 |\n|---|---|---|---|';
            const formatted = addedRows.map((r) => (r.startsWith('|') ? r : `| ${r} |`)).join('\n');
            await writeAtomic(knowPath, `${header}\n${formatted}\n`);
            landed.push('知情.md');
        }
    }
    // 6. 【连锁】+ 自动归档已结束链
    for (const body of blocks['连锁'] || []) {
        if (isBlankValue(body))
            continue;
        const chainPath = path.join(saveDir, '连锁.md');
        const old = await readTextSafe(chainPath);
        await writeAtomic(chainPath, old.trim() ? `${old.trimEnd()}\n\n${body.trim()}\n` : `${body.trim()}\n`);
        await archiveFinishedChains(saveDir);
        landed.push('连锁.md');
    }
    // 7. 【待确认】+【数字核对】
    const pendItems = [];
    for (const b of blocks['待确认'] || []) {
        if (!isBlankValue(b))
            pendItems.push(...b.split(/\r?\n/).map((x) => x.trim()).filter(Boolean));
    }
    for (const b of blocks['数字核对'] || []) {
        if (!isBlankValue(b)) {
            pendItems.push(...b.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).map((x) => `- [数字] ${x.replace(/^[-*•]\s+/, '')}`));
        }
    }
    if (pendItems.length > 0) {
        const pendPath = path.join(saveDir, 'pending.md');
        const old = await readTextSafe(pendPath);
        await writeAtomic(pendPath, `${old.trim() ? old.trimEnd() + '\n' : ''}${pendItems.join('\n')}\n`);
        landed.push('pending.md');
    }
    // 8. 【元指令】
    for (const body of blocks['元指令'] || []) {
        if (isBlankValue(body))
            continue;
        const lines = body.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).slice(-META_MAX);
        if (lines.length > 0) {
            await writeAtomic(path.join(saveDir, '元指令.md'), lines.join('\n') + '\n');
            landed.push('元指令.md');
        }
    }
    // 9. 【变量】委托 M04 `@narramem/vars-core`（开局 turn===0 时即使无【变量】块也按默认树落盘）
    const varBodies = (blocks['变量'] || []).filter((b) => !isBlankValue(b));
    const schema = await loadWorldVarSchema(opts.worldDir);
    if (schema && (varBodies.length > 0 || (turn === 0 && !(await exists(path.join(saveDir, '变量.json')))))) {
        const varPath = path.join(saveDir, '变量.json');
        const sceneMeta = await readSceneMeta(saveDir);
        const rawCur = await readJsonSafe(varPath, {});
        const curState = normalizeVars(schema, rawCur, sceneMeta);
        const lines = varBodies.join('\n').split(/\r?\n/).filter((x) => x.trim());
        const res = lines.length > 0
            ? applyScribeVarLines(schema, curState, lines, sceneMeta)
            : { nextState: curState, changes: [], warnings: [] };
        warnings.push(...res.warnings);
        if (res.changes.length > 0 || !(await exists(varPath))) {
            await writeJsonAtomic(varPath, stripDerivedForSave(schema, res.nextState));
            if (res.changes.length > 0) {
                await appendLedger(saveDir, '变量账.jsonl', { turn, changes: res.changes });
            }
            landed.push(`变量.json（${res.changes.length} 项）`);
        }
    }
    // 10. 【角色·X】与建档兼容的【当前·X】/【关系网·X】/【记忆·X】
    for (const [key, bodies] of Object.entries(blocks)) {
        if (key.startsWith('角色·') || key.startsWith('当前·') || key.startsWith('关系网·') || key.startsWith('记忆·')) {
            const charName = cleanCharBlockName(key.split('·', 2)[1] || '');
            if (!charName)
                continue;
            for (const body of bodies) {
                if (isBlankValue(body))
                    continue;
                const wrapped = key.startsWith('关系网·')
                    ? `关系网：\n${body}`
                    : key.startsWith('记忆·')
                        ? `记忆详细：${body}`
                        : body;
                const label = await landCharacter(saveDir, turn, charName, wrapped, opts.userRole, opts.worldDir);
                if (label)
                    landed.push(label);
            }
        }
    }
    // 11. 【性爱·X】表层 + 里层
    for (const [key, bodies] of Object.entries(blocks)) {
        if (!key.startsWith('性爱·'))
            continue;
        const charName = cleanCharBlockName(key.split('·', 2)[1] || '');
        if (!charName)
            continue;
        for (const body of bodies) {
            if (isBlankValue(body))
                continue;
            const f = parseFields(body, BED_FIELDS);
            const part = (f['部位'] || '综合').trim();
            const topPath = path.join(saveDir, '性爱', `${charName}.md`);
            const oldTop = await readTextSafe(topPath);
            const play = f['玩法'] || '';
            if (play) {
                await writeAtomic(topPath, `${oldTop.trim() ? oldTop.trimEnd() + '\n' : ''}- ${part}：${play}\n`);
            }
            if (f['样子'] || f['详细']) {
                const deepPath = path.join(saveDir, '性爱', charName, `${part}.md`);
                const oldDeep = await readTextSafe(deepPath);
                const seg = [`## ${padTurn(turn)}`, f['样子'] ? `样子：${f['样子']}` : '', f['详细'] || '']
                    .filter(Boolean)
                    .join('\n');
                await writeAtomic(deepPath, `${oldDeep.trim() ? oldDeep.trimEnd() + '\n\n' : ''}${seg}\n`);
            }
            landed.push(`性爱/${charName}.md`);
        }
    }
    // 12. 【人物TAG·X】/【外观·X】基础落盘
    for (const [key, bodies] of Object.entries(blocks)) {
        if (!key.startsWith('人物TAG·') && !key.startsWith('外观·'))
            continue;
        const charName = cleanCharBlockName(key.split('·', 2)[1] || '');
        if (!charName)
            continue;
        const lookPath = path.join(saveDir, '外观', `${charName}.json`);
        const cur = await readJsonSafe(lookPath, {});
        const locked = new Set(Array.isArray(cur['手改格']) ? cur['手改格'] : []);
        for (const body of bodies) {
            for (const ln of body.split(/\r?\n/)) {
                const m = /^([^：:]+)[：:]\s*(.*)$/.exec(ln.trim());
                if (!m)
                    continue;
                const k = m[1].trim();
                const v = m[2].trim();
                if (!k || !v || locked.has(k))
                    continue;
                cur[k] = v;
            }
        }
        await ensureDir(path.dirname(lookPath));
        await writeJsonAtomic(lookPath, cur);
        landed.push(`外观/${charName}.json`);
    }
    return { landed: [...new Set(landed)], warnings };
}
//# sourceMappingURL=scribe-lander.js.map