import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseStPngCard } from '@narramem/world-core';
import { importStPngToWorld } from '../world/world-service.js';
import { auditWorldCard, checkCardFile } from './card-auditor.js';
import { CardWriteSession, recordStudioUndoTurn, undoStudioChanges } from './card-writer-store.js';
import { runStudioCodingAgentTurn } from './coding-agent.js';
import { applyLegacyBasics, applyLegacyLorebook, applyLegacyRegexToCard, cleanupLegacyPending, inspectLegacyCard, } from './legacy-inspector.js';
import { importFromStLibraryFile, importPngBufferSmart, listStLibraryCards, NARRAMEM_ST_TAG_ID, NARRAMEM_ST_TAG_NAME, syncWorldToStLibrary, } from './st-library-sync.js';
import { exportWorldToStPng } from './st-png-exporter.js';
import { applyStudioProposals, createTemplateFile, listFileVersions, restoreFileVersion } from './step-writer.js';
import { StudioToolbox } from './studio-toolbox.js';
import { parseStudioCommands, runStudioChatTurn } from './write-card-agent.js';
const tmpDirs = [];
async function makeTempRoot() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nm-m11-'));
    tmpDirs.push(dir);
    return dir;
}
afterEach(async () => {
    while (tmpDirs.length > 0) {
        await fs.rm(tmpDirs.pop(), { recursive: true, force: true });
    }
});
describe('M11 Conversational Card Studio, Auditor, Undo & ST PNG Roundtrip', () => {
    it('enforces read-before-write SHA-256 hash lock, 30-version archive, and exact turn undo', async () => {
        const root = await makeTempRoot();
        const worldDir = path.join(root, 'worlds', '测试世界');
        await fs.mkdir(worldDir, { recursive: true });
        await fs.writeFile(path.join(worldDir, '世界.md'), '---\ntype: 世界\nalways: true\n---\n初始世界观\n', 'utf8');
        const session = new CardWriteSession(worldDir);
        // 1. 未读已有文件直接写卡 -> 必须拦截
        await expect(session.writeFileGuarded('世界.md', '直接覆盖')).rejects.toThrow(/写前必读拦截/);
        // 2. 先读获取哈希锁，再写 -> 成功；若外部手改后写 -> 哈希冲突拦截
        await session.readFileForEdit('世界.md');
        await fs.writeFile(path.join(worldDir, '世界.md'), '外部手动修改内容', 'utf8');
        await expect(session.writeFileGuarded('世界.md', '过期写入')).rejects.toThrow(/哈希冲突拦截/);
        // 3. 重读后写入并新建文件，随后一键按轮撤回 -> 100% 恢复
        await session.readFileForEdit('世界.md');
        await session.writeFileGuarded('世界.md', '---\ntype: 世界\nalways: true\n---\n新版世界观\n');
        await session.writeFileGuarded('开场白_01.md', '---\ntype: 开场白\n---\n欢迎来到新世界。\n');
        const turnId = await recordStudioUndoTurn(root, '测试世界', session.turnChanges);
        expect(turnId).toBe(1);
        const undone = await undoStudioChanges(root, '测试世界', worldDir);
        expect(undone.undoneTurns).toBe(1);
        expect(await fs.readFile(path.join(worldDir, '世界.md'), 'utf8')).toBe('外部手动修改内容');
        await expect(fs.stat(path.join(worldDir, '开场白_01.md'))).rejects.toThrow();
    });
    it('catches lazy placeholders, invalid types, duplicate ## 开局, and dead entries in auditor', async () => {
        const root = await makeTempRoot();
        const worldDir = path.join(root, 'worlds', '体检世界');
        await fs.mkdir(worldDir, { recursive: true });
        const lazyIssues = await checkCardFile(worldDir, '角色.md', '---\ntype: 角色\n---\n性格略，其余不变。');
        expect(lazyIssues.some((i) => i.code === 'LAZY_PLACEHOLDER')).toBe(true);
        const badType = await checkCardFile(worldDir, 'x.md', '---\ntype: 瞎编类型\n---\n内容');
        expect(badType.some((i) => i.code === 'INVALID_TYPE')).toBe(true);
        const dupOpen = await checkCardFile(worldDir, '开场白_01.md', '正文\n## 开局\nA\n## 开局\nB');
        expect(dupOpen.some((i) => i.code === 'DUPLICATE_OPENING_BLOCK')).toBe(true);
        await fs.writeFile(path.join(worldDir, '死条目.md'), '---\ntype: 条目\n---\n既无常驻也无关键词也无条件\n', 'utf8');
        const report = await auditWorldCard(worldDir, '体检世界');
        expect(report.issues.some((i) => i.code === 'DEAD_ENTRY')).toBe(true);
        expect(report.issues.some((i) => i.code === 'NO_OPENING')).toBe(true);
    });
    it('parses pseudo-agent 《指令》 protocol and flags truncated outputs missing 《完》', () => {
        const truncated = '《写卡:世界.md》\n---\ntype: 世界\n---\n写到一半断了';
        const p1 = parseStudioCommands(truncated);
        expect(p1.complete).toBe(false);
        const ok = `先读文件再写：
《读:世界.md》
《写卡:开场白_01.md》
---
type: 开场白
---
细雨落青石。
《/写卡》
《体检》
《完》`;
        const p2 = parseStudioCommands(ok);
        expect(p2.complete).toBe(true);
        expect(p2.commands.map((c) => c.kind)).toEqual(['读', '写卡', '体检']);
    });
    it('exports Narramem worldbook to valid ST V2/V3 PNG and re-imports cleanly with constant vs keyword separation', async () => {
        const root = await makeTempRoot();
        const worldDir = path.join(root, 'worlds', '青石剑馆');
        await fs.mkdir(worldDir, { recursive: true });
        await fs.writeFile(path.join(worldDir, '世界.md'), '---\ntype: 世界\nalways: true\n---\n江南剑馆。\n', 'utf8');
        await fs.writeFile(path.join(worldDir, '秘辛.md'), '---\ntype: 条目\ntags: [秘辛, 失火]\n---\n三年前失火真相。\n', 'utf8');
        await fs.writeFile(path.join(worldDir, '开场白_01.md'), '---\ntype: 开场白\n---\n雨夜推门。\n', 'utf8');
        const pngBuf = await exportWorldToStPng(worldDir, '青石剑馆');
        const parsed = parseStPngCard(pngBuf);
        expect(parsed.name).toBe('青石剑馆');
        expect(parsed.firstMes).toContain('雨夜推门');
        expect(parsed.characterBook?.entries.length).toBe(1);
        // 反向导回叙忆目录，确认即刻可玩且常驻与关键词分明
        const reimported = await importStPngToWorld(root, pngBuf, '青石剑馆_重导入');
        expect(reimported.readyToPlay).toBe(true);
        expect(reimported.stats.constantEntries).toBeGreaterThanOrEqual(1);
        expect(reimported.stats.keywordEntries).toBe(1);
        expect(reimported.stats.openings).toBe(1);
    });
    it('stage 5C: creates 0-token templates, applies diff proposals with undo, and restores archived file versions', async () => {
        const root = await makeTempRoot();
        const worldDir = path.join(root, 'worlds', '听雨楼');
        await fs.mkdir(worldDir, { recursive: true });
        const wTpl = await createTemplateFile(worldDir, 'world', '江湖总纲');
        const vTpl = await createTemplateFile(worldDir, 'vars');
        const oTpl = await createTemplateFile(worldDir, 'opening', '暴雨推门');
        expect(wTpl.path).toBe('世界_江湖总纲.md');
        expect(vTpl.path).toBe('变量.md');
        expect(oTpl.path).toBe('开场白_01.md');
        const applied = await applyStudioProposals(root, '听雨楼', [
            { path: '世界_江湖总纲.md', content: '---\ntype: 世界\nalways: true\n---\n# 江湖总纲 V2\n听雨楼暗流涌动。\n' },
        ]);
        expect(applied.changedFiles).toEqual(['世界_江湖总纲.md']);
        expect(applied.audit.errorCount).toBe(0);
        const vers = await listFileVersions(worldDir, '世界_江湖总纲.md');
        expect(vers.length).toBeGreaterThanOrEqual(1);
        const restored = await restoreFileVersion(root, '听雨楼', '世界_江湖总纲.md', vers[0].id);
        expect(restored.content).toContain('# 江湖总纲');
    });
    it('stage 8C: syncs Narramem world to native ST characters dir with gold tag and lossless PNG roundtrip', async () => {
        const root = await makeTempRoot();
        const stUserRoot = path.join(root, 'st-user');
        const stCharsDir = path.join(stUserRoot, 'characters');
        await fs.mkdir(stCharsDir, { recursive: true });
        await fs.writeFile(path.join(stUserRoot, 'settings.json'), JSON.stringify({ theme: 'Dark', tags: [{ id: 't1', name: 'ST Default' }], tag_map: { 'old.png': ['t1'] } }, null, 2), 'utf8');
        const worldDir = path.join(root, 'worlds', '墨雨茶肆');
        await fs.mkdir(worldDir, { recursive: true });
        await fs.writeFile(path.join(worldDir, '_卡片信息.json'), JSON.stringify({ 简介: '江南雨夜茶肆', 标签: ['武侠'] }), 'utf8');
        await fs.writeFile(path.join(worldDir, '这个世界.md'), '---\ntype: 世界\nalways: true\n---\n江南古镇雨夜茶肆。\n', 'utf8');
        const varMd = '---\ntype: 变量\n位置: 正文尾\n---\n## 局势\n银两: 数字 0~999 默认 88\n';
        await fs.writeFile(path.join(worldDir, '变量.md'), varMd, 'utf8');
        await fs.writeFile(path.join(worldDir, '开场白_雨夜.md'), '---\ntype: 开场白\n---\n檐外雨声淅沥。\n## 开局\n【变量】\n银两: 88\n', 'utf8');
        const userDirs = { root: stUserRoot, characters: stCharsDir };
        const syncRes = await syncWorldToStLibrary(worldDir, '墨雨茶肆', userDirs);
        expect(syncRes.synced).toBe(true);
        expect(syncRes.fileName).toBe('叙忆_墨雨茶肆.png');
        // 验证 ST settings.json 保留原有配置并新增金色「叙忆」标签
        const updatedSettings = JSON.parse(await fs.readFile(path.join(stUserRoot, 'settings.json'), 'utf8'));
        expect(updatedSettings.theme).toBe('Dark');
        expect(updatedSettings.tags.some((t) => t.id === NARRAMEM_ST_TAG_ID && t.name === NARRAMEM_ST_TAG_NAME)).toBe(true);
        expect(updatedSettings.tag_map['叙忆_墨雨茶肆.png']).toContain(NARRAMEM_ST_TAG_ID);
        expect(updatedSettings.tag_map['old.png']).toEqual(['t1']);
        // 验证双向扫描能识别为 narramem 原生无损卡
        const listed = await listStLibraryCards(userDirs, new Set(['墨雨茶肆']));
        expect(listed.length).toBe(1);
        expect(listed[0].kind).toBe('narramem');
        expect(listed[0].hasLosslessBundle).toBe(true);
        expect(listed[0].alreadyInWorlds).toBe(true);
        // 导出 PNG 并无损还原到新目录，核对 变量.md 逐字无损！
        const exportedBuf = await exportWorldToStPng(worldDir, '墨雨茶肆');
        const restoredWorlds = path.join(root, 'restored-worlds');
        const smart = await importPngBufferSmart(exportedBuf, restoredWorlds, '墨雨茶肆_分享版');
        expect(smart.lossless).toBe(true);
        expect(smart.readyToPlay).toBe(true);
        expect(await fs.readFile(path.join(restoredWorlds, '墨雨茶肆_分享版', '变量.md'), 'utf8')).toBe(varMd);
        // 直接从 ST 角色卡库一键导入
        const fromSt = await importFromStLibraryFile(syncRes.fileName, userDirs, restoredWorlds, '墨雨茶肆_从ST导入');
        expect(fromSt.lossless).toBe(true);
        expect(fromSt.filesWritten).toContain('变量.md');
    });
    it('stage 8B: StudioToolbox supports brainstorming auto-create card and confirmBeforeWrite virtual staging', async () => {
        const root = await makeTempRoot();
        const box = new StudioToolbox(root, '', true);
        expect(box.hasWorld).toBe(false);
        const created = await box.createCard('云帆阁', '海商古港物语');
        expect(created.ok).toBe(true);
        expect(box.worldName).toBe('云帆阁');
        // 写前确认模式：写入暂存区，不直接写磁盘，但同轮 readFile 能读到最新暂存内容
        const wr = await box.writeFile('这个世界.md', '---\ntype: 世界\nalways: true\n---\n港口风声猎猎。\n');
        expect(wr.ok).toBe(true);
        expect(wr.pending).toBe(true);
        await expect(fs.stat(path.join(root, 'worlds', '云帆阁', '这个世界.md'))).rejects.toThrow();
        const rd = await box.readFile('这个世界.md');
        expect(rd.ok).toBe(true);
        expect(rd.message).toContain('港口风声猎猎');
        // 同轮 editFile 能基于暂存内容精准修改
        const ed = await box.editFile('这个世界.md', [{ oldText: '风声猎猎', newText: '灯火通明' }]);
        expect(ed.ok).toBe(true);
        expect(box.getStagedProposals()[0].newContent).toContain('灯火通明');
    });
    it('stage 8B: runs built-in True Coding Agent native tool-calling loop end-to-end with auto ST sync', async () => {
        const root = await makeTempRoot();
        const stUserRoot = path.join(root, 'st-user');
        const stCharsDir = path.join(stUserRoot, 'characters');
        await fs.mkdir(stCharsDir, { recursive: true });
        await fs.writeFile(path.join(stUserRoot, 'settings.json'), JSON.stringify({ tags: [], tag_map: {} }), 'utf8');
        // 本地 Mock OpenAI SSE 服务端：模拟真 Agent 依次调用 read_guide -> create_card -> write_file -> run_audit -> 最终回复
        let callIdx = 0;
        const server = http.createServer((req, res) => {
            let body = '';
            req.on('data', (c) => (body += c));
            req.on('end', () => {
                callIdx += 1;
                res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
                const emit = (delta, finish = null) => {
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
                };
                if (callIdx === 1) {
                    emit({
                        tool_calls: [
                            { index: 0, id: 'c1', type: 'function', function: { name: 'read_guide', arguments: JSON.stringify({ name: '写卡必读' }) } },
                            { index: 1, id: 'c2', type: 'function', function: { name: 'create_card', arguments: JSON.stringify({ cardName: '竹林小筑', summary: '山间茶寮物语' }) } },
                        ],
                    });
                    emit({}, 'tool_calls');
                }
                else if (callIdx === 2) {
                    emit({
                        tool_calls: [
                            {
                                index: 0,
                                id: 'c3',
                                type: 'function',
                                function: {
                                    name: 'write_file',
                                    arguments: JSON.stringify({ path: '这个世界.md', content: '---\ntype: 世界\nalways: true\n---\n青山翠竹间的古茶寮。\n' }),
                                },
                            },
                            {
                                index: 1,
                                id: 'c4',
                                type: 'function',
                                function: {
                                    name: 'write_file',
                                    arguments: JSON.stringify({ path: '开场白_初晴.md', content: '---\ntype: 开场白\n---\n雨后竹林清气扑面。\n' }),
                                },
                            },
                        ],
                    });
                    emit({}, 'tool_calls');
                }
                else if (callIdx === 3) {
                    emit({
                        tool_calls: [{ index: 0, id: 'c5', type: 'function', function: { name: 'run_audit', arguments: '{}' } }],
                    });
                    emit({}, 'tool_calls');
                }
                else {
                    emit({ content: '已为你建好「竹林小筑」，完成世界观与开场白并通过 0 错体检！' });
                    emit({}, 'stop');
                }
                res.write('data: [DONE]\n\n');
                res.end();
            });
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
        const port = server.address().port;
        try {
            const events = [];
            for await (const ev of runStudioCodingAgentTurn({
                userNarramemRoot: root,
                userDirs: { root: stUserRoot, characters: stCharsDir },
                worldName: '',
                userMessage: '帮我从零建一张山间竹林茶寮的正常角色卡',
                targetOverride: {
                    source: 'mock',
                    baseUrl: `http://127.0.0.1:${port}/v1`,
                    apiKey: 'mock-key',
                    model: 'mock-coder',
                    isLocal: true,
                    isAnthropic: false,
                },
            })) {
                events.push(ev);
            }
            const doneEv = events.find((e) => e.type === 'done');
            expect(doneEv).toBeDefined();
            expect(doneEv.mode).toBe('agent');
            expect(doneEv.worldName).toBe('竹林小筑');
            expect(doneEv.changedFiles).toContain('这个世界.md');
            expect(doneEv.changedFiles).toContain('开场白_初晴.md');
            expect(doneEv.stSynced).toBe(true);
            expect(doneEv.audit.errorCount).toBe(0);
            // 确认原生酒馆角色卡库里已经生成带叙忆标记的 PNG
            const stPng = path.join(stCharsDir, '叙忆_竹林小筑.png');
            expect((await fs.stat(stPng)).size).toBeGreaterThan(100);
        }
        finally {
            server.close();
        }
    });
    it('stage 8B: runs pseudo-agent mode with custom ST preset shell and 《原》/《新》 edit syntax', async () => {
        const root = await makeTempRoot();
        const stUserRoot = path.join(root, 'st-user');
        const stPresetsDir = path.join(stUserRoot, 'OpenAI Settings');
        await fs.mkdir(stPresetsDir, { recursive: true });
        await fs.writeFile(path.join(stPresetsDir, '我的写卡壳.json'), JSON.stringify({
            prompts: [{ identifier: 'main', role: 'system', content: '自定义写卡外层壳标记_SHELL_OK', enabled: true }],
            prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
        }), 'utf8');
        const seenSystemPrompts = [];
        let step = 0;
        const server = http.createServer((req, res) => {
            let body = '';
            req.on('data', (c) => (body += c));
            req.on('end', () => {
                step += 1;
                const parsed = JSON.parse(body);
                seenSystemPrompts.push(String(parsed.messages?.[0]?.content || ''));
                res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
                const emit = (content) => {
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`);
                    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
                };
                if (step === 1) {
                    emit('先建卡并写入世界观：\n《建卡:古道客栈|风雪古道》\n《写卡:这个世界.md》\n---\ntype: 世界\nalways: true\n---\n风雪古道旧客栈。\n《/写卡》\n《完》');
                }
                else if (step === 2) {
                    emit('改一下细节：\n《改:这个世界.md》\n《原》\n旧客栈\n《新》\n青灯客栈\n《/改》\n《完》');
                }
                else {
                    emit('已按你的预设壳完成新建与精修！\n《完》');
                }
                res.write('data: [DONE]\n\n');
                res.end();
            });
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
        const port = server.address().port;
        try {
            const events = [];
            for await (const ev of runStudioChatTurn({
                userNarramemRoot: root,
                userDirs: { root: stUserRoot, openaiSettings: stPresetsDir },
                worldName: '',
                userMessage: '帮我建个古道客栈卡',
                presetShellName: '我的写卡壳',
                confirmBeforeWrite: true,
                targetOverride: {
                    source: 'mock',
                    baseUrl: `http://127.0.0.1:${port}/v1`,
                    apiKey: 'mock-key',
                    model: 'mock-pseudo',
                    isLocal: true,
                    isAnthropic: false,
                },
            })) {
                events.push(ev);
            }
            expect(seenSystemPrompts[0]).toContain('自定义写卡外层壳标记_SHELL_OK');
            const doneEv = events.find((e) => e.type === 'done');
            expect(doneEv.mode).toBe('pseudo');
            expect(doneEv.worldName).toBe('古道客栈');
            expect(doneEv.proposals.length).toBe(1);
            expect(doneEv.proposals[0].newContent).toContain('青灯客栈');
        }
        finally {
            server.close();
        }
    });
    it('legacy-inspector: visually breaks down ST card into 5 stages and supports 0-token direct lorebook & regex migration', async () => {
        const root = await makeTempRoot();
        const worldDir = path.join(root, 'worlds', '老卡测试');
        await fs.mkdir(path.join(worldDir, '_待转化'), { recursive: true });
        await fs.writeFile(path.join(worldDir, '_待转化', '世界书_002_好感变量.md'), '---\n原常驻: true\n---\n[initvar] stat_data.好感 = 10', 'utf8');
        await fs.writeFile(path.join(worldDir, '_原卡.json'), JSON.stringify({
            spec: 'chara_card_v2',
            data: {
                name: '清风客栈',
                description: '掌柜阿青守着古道客栈。',
                personality: '沉稳',
                scenario: '大雪封山之夜。',
                first_mes: '客官请进，{{user}}。',
                alternate_greetings: ['次日清晨，雪霁天晴。'],
                character_book: {
                    entries: [
                        { comment: '客栈格局', keys: ['客栈', '后院'], constant: false, enabled: true, content: '前堂三间，后院一井。' },
                        { comment: '好感变量', keys: [], constant: true, enabled: true, content: '[initvar]\n<UpdateVariable>_.set("好感", 10)</UpdateVariable>' },
                        { comment: '废案条目', keys: ['废案'], constant: false, enabled: false, content: '已禁用草稿。' },
                    ],
                },
                extensions: {
                    regex_scripts: [
                        {
                            scriptName: '古风状态美化',
                            findRegex: '/<status>([\\s\\S]*?)<\\/status>/g',
                            replaceString: '<div class="card-status">$1</div>',
                            placement: [2],
                            disabled: false,
                        },
                    ],
                },
            },
        }), 'utf8');
        const plan0 = await inspectLegacyCard(worldDir, '老卡测试');
        expect(plan0).not.toBeNull();
        expect(plan0.basics.openings.length).toBe(2);
        expect(plan0.lorebook.total).toBe(3);
        expect(plan0.lorebook.cleanCount).toBe(1);
        expect(plan0.lorebook.legacyCount).toBe(1);
        expect(plan0.lorebook.disabledCount).toBe(1);
        expect(plan0.variables.sourceCount).toBe(1);
        expect(plan0.frontend.items.length).toBe(1);
        expect(plan0.frontend.items[0].kind).toBe('regex_html');
        // 第 1 步：0 Token 直转基础与开场
        const bRes = await applyLegacyBasics(worldDir, '老卡测试', { openingIndices: [0, 1] });
        expect(bRes.written).toContain('世界.md');
        expect(bRes.written).toContain('开场白_01_默认.md');
        expect(bRes.written).toContain('开场白_02_备选.md');
        // 第 2 步：0 Token 直转勾选的世界书条目 #0
        const lRes = await applyLegacyLorebook(worldDir, { indices: [0], mode: 'auto' });
        expect(lRes.written).toEqual(['001_客栈格局.md']);
        expect(await fs.readFile(path.join(worldDir, '001_客栈格局.md'), 'utf8')).toContain('type: 条目');
        // 第 4 步：0 Token 直接将原卡正则迁入 正则.json
        const rRes = await applyLegacyRegexToCard(worldDir, [0]);
        expect(rRes.imported).toBe(1);
        expect(rRes.totalCardRegex).toBe(1);
        const savedRx = JSON.parse(await fs.readFile(path.join(worldDir, '正则.json'), 'utf8'));
        expect(savedRx[0].scriptName).toBe('古风状态美化');
        // 第 5 步：清理 _待转化/ 临时文件（默认保留 _原卡.json）
        const cRes = await cleanupLegacyPending(worldDir, { removeRawJson: false });
        expect(cRes.removed).toContain('_待转化/');
        const planAfter = await inspectLegacyCard(worldDir, '老卡测试');
        expect(planAfter.finalize.pendingFiles.length).toBe(0);
        expect(planAfter.frontend.cardRegexCount).toBe(1);
    });
});
//# sourceMappingURL=studio.test.js.map