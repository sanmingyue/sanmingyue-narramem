import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readPlayActivity, removeSaveActivity, touchSaveActivity, updateSaveActivityMeta, updateWorldActivityMeta, } from './play-activity.js';
const tmpDirs = [];
afterEach(async () => {
    while (tmpDirs.length > 0) {
        await fs.rm(tmpDirs.pop(), { recursive: true, force: true });
    }
});
describe('Stage 9 MRU Play Activity Ledger & Parent-Child Save Ordering', () => {
    it('tracks exact MRU card order (play Card 1 -> play Card 2 -> Card 2 first -> resume Card 1 -> Card 1 first) plus pin/rename/delete', async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nm-mru-'));
        tmpDirs.push(root);
        await touchSaveActivity(root, {
            saveId: '卡1_01',
            worldBook: '卡1',
            lastTurn: 3,
            lastPreview: '初入茶馆',
            nowIso: '2026-12-09T10:00:00.000Z',
        });
        await touchSaveActivity(root, {
            saveId: '卡2_01',
            worldBook: '卡2',
            lastTurn: 1,
            lastPreview: '踏雪而来',
            nowIso: '2026-12-09T10:05:00.000Z',
        });
        await touchSaveActivity(root, {
            saveId: '卡2_02',
            worldBook: '卡2',
            lastTurn: 5,
            lastPreview: '二周目分支',
            nowIso: '2026-12-09T10:08:00.000Z',
        });
        let ledger = await readPlayActivity(root);
        const order1 = Object.entries(ledger.worlds)
            .sort((a, b) => (b[1].lastPlayedAt || '').localeCompare(a[1].lastPlayedAt || ''))
            .map(([name]) => name);
        expect(order1).toEqual(['卡2', '卡1']);
        expect(ledger.worlds['卡2']?.lastSaveId).toBe('卡2_02');
        // 重新玩卡1 → 卡1立刻浮到最前
        await touchSaveActivity(root, {
            saveId: '卡1_01',
            worldBook: '卡1',
            lastTurn: 4,
            nowIso: '2026-12-09T10:12:00.000Z',
        });
        ledger = await readPlayActivity(root);
        const order2 = Object.entries(ledger.worlds)
            .sort((a, b) => (b[1].lastPlayedAt || '').localeCompare(a[1].lastPlayedAt || ''))
            .map(([name]) => name);
        expect(order2).toEqual(['卡1', '卡2']);
        // 置顶与重命名存档 + 收藏卡片
        const renamed = await updateSaveActivityMeta(root, '卡2_02', { pinned: true, displayName: '雪夜二周目' });
        expect(renamed.pinned).toBe(true);
        expect(renamed.displayName).toBe('雪夜二周目');
        const fav = await updateWorldActivityMeta(root, '卡2', { favorite: true });
        expect(fav.favorite).toBe(true);
        // 删除 卡2_02 后，卡2 的 lastSaveId 自动回落到剩余的 卡2_01
        await removeSaveActivity(root, '卡2_02');
        ledger = await readPlayActivity(root);
        expect(ledger.saves['卡2_02']).toBeUndefined();
        expect(ledger.worlds['卡2']?.lastSaveId).toBe('卡2_01');
    });
});
//# sourceMappingURL=play-activity.test.js.map