import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TypedEventBus } from '@narramem/shared';
import { applyCompactResult, listSingleTurnTimelines, maybeRunCompact } from './compact.js';
import { readTurnTier, saveVersion } from '../runtime/snapshot-manager.js';
import { landDreamOutput, readDream, renderDreamForWriter } from './dream.js';
import { LogisticsQueue } from './logistics-queue.js';
import { filterOffscreenAdvanceOutput } from './offscreen.js';
import { canRollbackTidy, rollbackTidyOnce, saveTidyRollback, tidyMergeChars, tidyRenameChar, } from './tidy.js';
const tmpDirs = [];
async function makeTempSave() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nm-m07-'));
    tmpDirs.push(dir);
    await fs.mkdir(path.join(dir, 'characters'), { recursive: true });
    await fs.mkdir(path.join(dir, '记忆'), { recursive: true });
    await fs.mkdir(path.join(dir, 'timeline'), { recursive: true });
    return dir;
}
afterEach(async () => {
    while (tmpDirs.length > 0) {
        await fs.rm(tmpDirs.pop(), { recursive: true, force: true });
    }
});
describe('M07 Background Life-Cycle (Dream, Compact, Tidy, Offscreen, Queue Guard)', () => {
    it('enforces Dream 3 golden rules: fingerprint auto-lock, tombstone rejection, and 2-empty finalize', async () => {
        const saveDir = await makeTempSave();
        // 第 1 次落盘：写入 2 条规律
        const r1 = await landDreamOutput(saveDir, 4, `【梦呓】
说话｜被人当面质疑时｜先沉默两秒再反问｜不是心虚，是在确认对方底牌｜T002、T004｜反复这样
做事｜进入陌生房间｜习惯先看窗户和门闩｜极强防备心｜T001｜像是这样`);
        expect(r1.added).toBe(2);
        expect(r1.done).toBe(false);
        // 模拟玩家直接手动改写第 1 条文字，并给第 2 条加上「｜不要」墓碑
        const dreamPath = path.join(saveDir, '梦呓.md');
        let raw = await fs.readFile(dreamPath, 'utf8');
        raw = raw
            .replace('是在确认对方底牌', '其实只是在思考怎么最省事')
            .replace('极强防备心｜T001｜像是这样', '极强防备心｜T001｜像是这样｜不要');
        await fs.writeFile(dreamPath, raw, 'utf8');
        // 再次提交同件内容：第 1 条自动指纹识别加「我确认」且内容零改动，第 2 条被墓碑拦截
        const r2 = await landDreamOutput(saveDir, 8, `【梦呓】
说话｜被人当面质疑时｜先沉默两秒再反问｜AI想强行改回旧理解｜T008｜他说过
做事｜进入陌生房间｜习惯先看窗户和门闩｜AI又想重新归纳｜T007｜反复这样
【定稿】`);
        expect(r2.added).toBe(0);
        expect(r2.skippedLocked).toBe(1);
        expect(r2.skippedTombstone).toBe(1);
        // 第 1 次空手建议定稿必须被拦下！
        expect(r2.done).toBe(false);
        const docAfter = await readDream(saveDir);
        const row1 = docAfter.rows.find((x) => x.block === '说话');
        expect(row1.locked).toBe(true);
        expect(row1.cells.join('｜')).toContain('其实只是在思考怎么最省事');
        // 写手读到的梦呓必须过滤掉墓碑行
        const writerView = await renderDreamForWriter(saveDir);
        expect(writerView).toContain('其实只是在思考怎么最省事');
        expect(writerView).not.toContain('极强防备心');
        // 连续第 2 次空手 + 定稿建议 -> 允许正式定稿
        const r3 = await landDreamOutput(saveDir, 12, '【梦呓】无\n【定稿】');
        expect(r3.done).toBe(true);
    });
    it('performs Tidy two-step sentinel rename (小雨 -> 陈小雨), merge, and 100% rollback', async () => {
        const saveDir = await makeTempSave();
        await fs.writeFile(path.join(saveDir, 'scene.md'), '在场：小雨、陈小雨、老白\n', 'utf8');
        await fs.writeFile(path.join(saveDir, 'characters', '小雨.md'), '# 小雨\n常称陈小雨。\n', 'utf8');
        await fs.writeFile(path.join(saveDir, 'characters', '老白.md'), '# 老白\n主卡\n', 'utf8');
        await fs.writeFile(path.join(saveDir, 'characters', '曲师老白.md'), '# 曲师老白\n重复卡\n', 'utf8');
        await saveTidyRollback(saveDir);
        expect(await canRollbackTidy(saveDir)).toBe(true);
        // 1. 简称改全名：不得把已有的「陈小雨」改坏成「陈陈小雨」
        await tidyRenameChar(saveDir, '小雨', '陈小雨');
        const renamedScene = await fs.readFile(path.join(saveDir, 'scene.md'), 'utf8');
        expect(renamedScene).toBe('在场：陈小雨、陈小雨、老白\n');
        expect(renamedScene).not.toContain('陈陈小雨');
        // 2. 合并重复角色卡
        await tidyMergeChars(saveDir, '曲师老白', '老白');
        const mergedCard = await fs.readFile(path.join(saveDir, 'characters', '老白.md'), 'utf8');
        expect(mergedCard).toContain('重复卡');
        // 3. 一键整次回滚：全部恢复整理前原样
        const rolled = await rollbackTidyOnce(saveDir);
        expect(rolled).toBe(true);
        expect(await fs.readFile(path.join(saveDir, 'scene.md'), 'utf8')).toBe('在场：小雨、陈小雨、老白\n');
        expect(await fs.readFile(path.join(saveDir, 'characters', '老白.md'), 'utf8')).toBe('# 老白\n主卡\n');
        expect(await fs.readFile(path.join(saveDir, 'characters', '曲师老白.md'), 'utf8')).toBe('# 曲师老白\n重复卡\n');
    });
    it('archives cold timeline entries into timeline/原件 during compaction', async () => {
        const saveDir = await makeTempSave();
        for (let i = 1; i <= 3; i++) {
            await fs.writeFile(path.join(saveDir, 'timeline', `T00${i}.md`), `事件 ${i}\n`, 'utf8');
        }
        const singles = await listSingleTurnTimelines(saveDir);
        const res = await applyCompactResult(saveDir, singles.slice(0, 2), '【压缩】\n轮次：T001~T002\n事件：初入剑馆');
        expect(res.rangeFile).toBe('0001-0002.md');
        expect(res.archivedCount).toBe(2);
        const remaining = await listSingleTurnTimelines(saveDir);
        expect(remaining.map((x) => x.file)).toEqual(['T003.md']);
        const archived = await fs.readFile(path.join(saveDir, 'timeline', '原件', 'T001.md'), 'utf8');
        expect(archived).toContain('事件 1');
    });
    it('ignores archived range files when checking compact threshold and restores exact turn tier', async () => {
        const saveDir = await makeTempSave();
        // 历史已压缩区间本身超过 15000 字，热单轮却很短，不应触发反复每 6 轮重压
        await fs.writeFile(path.join(saveDir, 'timeline', '0001-0040.md'), '压缩摘要'.repeat(5000), 'utf8');
        for (let i = 41; i <= 57; i++) {
            await fs.writeFile(path.join(saveDir, 'timeline', `T${String(i).padStart(3, '0')}.md`), `短事件 ${i}\n`, 'utf8');
        }
        const skipRes = await maybeRunCompact({ saveDir, force: false });
        expect(skipRes.ran).toBe(false);
        expect(skipRes.summary).toContain('未达压缩阈值');
        await saveVersion(saveDir, 5, '第5轮正文', {
            elapsedMs: 120,
            model: 'mock',
            tier: 3,
            stopDiagnosis: '',
        });
        expect(await readTurnTier(saveDir, 5)).toBe(3);
        expect(await readTurnTier(saveDir, 99)).toBe(0);
    });
    it('hard-blocks on-stage characters and player in offscreen advance output', () => {
        const raw = `【角色·林晚】
此刻：试图篡改在场人物

【角色·沈渡】
此刻：试图篡改玩家

【角色·周凛】
此刻：正冒雨赶往江南码头

【变量】
花名册.林晚.好感: +50
花名册.周凛.位置: 江南码头`;
        const { safeText, blocked } = filterOffscreenAdvanceOutput(raw, ['林晚', '沈渡']);
        expect(blocked).toHaveLength(3);
        expect(safeText).toContain('【角色·周凛】');
        expect(safeText).toContain('花名册.周凛.位置: 江南码头');
        expect(safeText).not.toContain('【角色·林晚】');
        expect(safeText).not.toContain('花名册.林晚.好感');
    });
    it('discards stale logistics jobs when rewind bumps save epoch', async () => {
        const saveDir = await makeTempSave();
        const bus = new TypedEventBus();
        const queue = new LogisticsQueue(bus);
        const key = 'default-user::save1';
        const e0 = queue.getEpoch(key);
        bus.emit('archive:rewound', { userHandle: 'default-user', saveId: 'save1', toTurn: 1 });
        expect(queue.getEpoch(key)).toBe(e0 + 1);
        const res = await queue.enqueue({ saveKey: key, saveDir, worldDir: saveDir, turn: 1, userRole: '沈渡' }, ['dream'], { force: false });
        expect(res[0]?.ran).toBe(false);
    });
});
//# sourceMappingURL=lifecycle.test.js.map