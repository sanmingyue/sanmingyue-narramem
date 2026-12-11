import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { landLookBlock, patchLookManually, readLook, readLookSummaryForWriter, renderLookForIllus } from './designer.js';
import { deleteIllusBlock, formatExistingIllusSummary, formatParagraphsForIllus, readIllusList, saveMoreIllus, savePrimaryIllus, } from './illus-director.js';
import { extractImageFromResponse, NaiImageBackend } from './image-gateway.js';
import { buildNaiPayload, DEFAULT_NAI_CONFIG, NAI_MODEL_V5_FULL, NAI_MODEL_V5_MEDIUM, parseIllusBlock, validateCardDrawSize, } from './nai-payload.js';
const tmpDirs = [];
async function makeTempSave() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nm-m08-'));
    tmpDirs.push(dir);
    return dir;
}
/** 构造最小合法 ZIP（deflate 压缩单张 PNG）用于无网络测试 ZIP 解压 */
function buildMiniZipWithPng(pngBytes, name = 'image_0.png') {
    const nameBuf = Buffer.from(name, 'utf8');
    const comp = zlib.deflateRawSync(pngBytes);
    // Local file header (30 + nameLen)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(pngBytes.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    const localRecord = Buffer.concat([lh, nameBuf, comp]);
    // Central directory header (46 + nameLen)
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(pngBytes.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(0, 42); // offset 0
    const cdRecord = Buffer.concat([cd, nameBuf]);
    // End of central directory (22)
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdRecord.length, 12);
    eocd.writeUInt32LE(localRecord.length, 16);
    return Buffer.concat([localRecord, cdRecord, eocd]);
}
afterEach(async () => {
    while (tmpDirs.length > 0) {
        await fs.rm(tmpDirs.pop(), { recursive: true, force: true });
    }
});
describe('M08 Appearance Designer & NAI Image Gateway', () => {
    it('respects manual lock (手改格), exposes only Chinese 样子 to writer, and only 可见 to illus', async () => {
        const saveDir = await makeTempSave();
        await landLookBlock(saveDir, 0, '林晚', `头发：long black hair
上身：cyan martial robe
内衣：white cotton camisole
样子：乌发木簪，一袭青布劲装`, true);
        // 写手只能拿到中文「样子」，绝不泄露英文 tag
        expect(await readLookSummaryForWriter(saveDir, '林晚')).toBe('乌发木簪，一袭青布劲装');
        // 建档时内衣「可见」默认空，不应泄露给插画
        const illusView0 = await renderLookForIllus(saveDir, '林晚');
        expect(illusView0).toContain('cyan martial robe');
        expect(illusView0).not.toContain('white cotton camisole');
        // 玩家手改发色并自动上锁「头发」
        await patchLookManually(saveDir, '林晚', { 头发: 'long silver hair, hair ornament' });
        // 设计师下一轮试图覆盖发色并脱掉上身：发色被锁保护，上身可见被清空
        await landLookBlock(saveDir, 1, '林晚', `头发：short brown hair
上身可见：无
内衣可见：white cotton camisole`, false);
        const lookAfter = await readLook(saveDir, '林晚');
        expect(lookAfter['头发']).toBe('long silver hair, hair ornament');
        expect(lookAfter['上身']?.['可见']).toBe('');
        expect(lookAfter['内衣']?.['可见']).toBe('white cotton camisole');
    });
    it('builds exact NAI v4.5, v5 Full, v5 Medium payloads and 9-grid coordinates', () => {
        const blk = parseIllusBlock(`<!--plan 居中构图-->
段: 2
positive: "rainy sword hall, lantern light"
negative_prompt: "modern clothes"
characters:
  - position: 左上
    prompt: "1girl, black hair, holding sword"
  - position: right
    prompt: "1boy, oil-paper umbrella"`, 123456);
        expect(blk['段']).toBe(2);
        expect(blk.seed).toBe(123456);
        const p45 = buildNaiPayload(DEFAULT_NAI_CONFIG, blk);
        expect(p45.parameters.params_version).toBe(3);
        expect(p45.parameters.v4_prompt.caption.char_captions[0].centers[0]).toEqual({ x: 0.25, y: 0.3 });
        expect(p45.parameters.v4_prompt.caption.char_captions[1].centers[0]).toEqual({ x: 0.75, y: 0.52 });
        const p5 = buildNaiPayload({ ...DEFAULT_NAI_CONFIG, model: NAI_MODEL_V5_FULL, transparentBackground: true }, blk);
        expect(p5.parameters.params_version).toBe(4);
        expect(p5.parameters.ucPresetId).toBe('none');
        expect(p5.parameters.straight_alpha).toBe(true);
        expect(p5.parameters.tag_hint_transparent_background).toBe(true);
        expect(p5.parameters.sm).toBeUndefined();
        const p5m = buildNaiPayload({ ...DEFAULT_NAI_CONFIG, model: NAI_MODEL_V5_MEDIUM }, blk);
        expect(p5m.parameters.steps).toBe(14);
        expect(p5m.parameters.ucPresetId).toBe('heavy');
        expect(p5m.parameters.cfg_rescale).toBeUndefined();
        expect(validateCardDrawSize(512, 768)).toEqual({ width: 512, height: 768 });
        expect(() => validateCardDrawSize(500, 768)).toThrow(/64 的倍数/);
    });
    it('extracts PNG from ZIP response, serializes same-token requests, and hits memory LRU cache', async () => {
        const fakePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('FAKE_PNG_DATA')]);
        const zipBuf = buildMiniZipWithPng(fakePng);
        const extracted = extractImageFromResponse(zipBuf);
        expect(extracted.contentType).toBe('image/png');
        expect(extracted.buffer.equals(fakePng)).toBe(true);
        let inFlight = 0;
        let maxConcurrent = 0;
        let fetchCalls = 0;
        const mockFetch = async () => {
            fetchCalls += 1;
            inFlight += 1;
            maxConcurrent = Math.max(maxConcurrent, inFlight);
            await new Promise((r) => setTimeout(r, 30));
            inFlight -= 1;
            return new Response(zipBuf, { status: 200 });
        };
        const backend = new NaiImageBackend(mockFetch);
        const req = {
            cacheKey: 'save1::T1::0',
            config: DEFAULT_NAI_CONFIG,
            token: 'test-nai-token-xyz',
            block: { positive: 'lantern light', seed: 42 },
            seedOverride: 42,
        };
        // 3 个同 token 并发请求同一张图：必须严格串行，且后 2 个直接命中内存 LRU 缓存！
        const [r1, r2, r3] = await Promise.all([backend.generate(req), backend.generate(req), backend.generate(req)]);
        expect(maxConcurrent).toBe(1);
        expect(fetchCalls).toBe(1);
        expect(r1.cached).toBe(false);
        expect(r2.cached).toBe(true);
        expect(r3.cached).toBe(true);
        expect(r2.buffer.equals(fakePng)).toBe(true);
    });
    it('appends manual illustrations without overwriting, formats anti-dup summary, and deletes single block', async () => {
        const saveDir = await makeTempSave();
        const primary = await savePrimaryIllus(saveDir, 3, {
            段: 2,
            seed: 1001,
            caption: '第二段抬头望来',
            positive: 'pov, 1girl, looking at viewer',
        });
        expect(primary.seed).toBe(1001);
        const added1 = await saveMoreIllus(saveDir, 3, [
            { 段: 1, seed: 2001, caption: '第一段推门', positive: '1girl, opening door' },
            { 段: 3, seed: 2002, caption: '第三段递茶', positive: '1girl, pouring tea' },
        ]);
        expect(added1.length).toBe(2);
        expect((await readIllusList(saveDir, 3)).map((x) => x.seed)).toEqual([1001, 2001, 2002]);
        // 再次生成追加，不得覆盖前 3 张
        const added2 = await saveMoreIllus(saveDir, 3, [
            { 段: 4, seed: 2003, caption: '第四段回眸', positive: '1girl, looking back' },
        ]);
        expect(added2.length).toBe(1);
        const listAfter = await readIllusList(saveDir, 3);
        expect(listAfter.map((x) => x.seed)).toEqual([1001, 2001, 2002, 2003]);
        // 标段 + 防重清单
        const numbered = formatParagraphsForIllus('`雨夜`\n\n第一段。\n\n第二段。');
        expect(numbered).toContain('[第1段] 第一段。');
        expect(numbered).toContain('[第2段] 第二段。');
        const summary = formatExistingIllusSummary(listAfter);
        expect(summary).toContain('共 4 张，严禁重复');
        expect(summary).toContain('第二段抬头望来');
        expect(summary).toContain('1girl, looking back');
        // 单张删除按 seed 精确定位
        const del = await deleteIllusBlock(saveDir, 3, 0, 2001);
        expect(del.deleted).toBe(true);
        expect(del.blocks.map((x) => x.seed)).toEqual([1001, 2002, 2003]);
    });
});
//# sourceMappingURL=visual.test.js.map