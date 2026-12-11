import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exists, readTextSafe } from '../kernel/storage-adapter.js';
import { readCardMeta, scanWorldCardFiles } from '../world/world-service.js';
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ALLOWED_BUNDLE_EXTS = new Set(['.md', '.json', '.html', '.css', '.js', '.mjs']);
const MAX_BUNDLE_BYTES = 3_500_000;
/**
 * 1×1 像素 PNG 兜底模板（仅在极端缺少 assets/default-card-cover.png 时使用）。
 */
const MINIMAL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[n] = c >>> 0;
    }
    return table;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}
function makeTextChunk(keyword, value) {
    const kwBuf = Buffer.from(keyword, 'latin1');
    const valBuf = Buffer.from(value, 'latin1');
    const data = Buffer.concat([kwBuf, Buffer.from([0]), valBuf]);
    const typeBuf = Buffer.from('tEXt', 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}
function injectPngTextChunks(basePng, chunks) {
    const iendPos = basePng.lastIndexOf(Buffer.from('IEND', 'ascii')) - 4;
    if (iendPos < 8)
        throw new Error('无效 PNG 模板');
    const before = basePng.subarray(0, iendPos);
    const after = basePng.subarray(iendPos);
    const injected = chunks.map(([k, v]) => makeTextChunk(k, v));
    return Buffer.concat([before, ...injected, after]);
}
async function resolveCoverPng(worldDir, overridePng) {
    if (overridePng && overridePng.length > 16)
        return overridePng;
    for (const name of ['封面.png', 'cover.png', 'avatar.png']) {
        const p = path.join(worldDir, name);
        if (await exists(p)) {
            const buf = await fs.readFile(p);
            if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
                return buf;
            }
        }
    }
    // 优先加载内建 GPT-2.6 典藏默认封面 PNG（兼容 dist/ 与 src/ 两种运行路径）
    for (const cand of [
        path.resolve(MODULE_DIR, '../../assets/default-card-cover.png'),
        path.resolve(MODULE_DIR, '../../../server-plugin/assets/default-card-cover.png'),
    ]) {
        if (await exists(cand)) {
            return fs.readFile(cand);
        }
    }
    return MINIMAL_PNG;
}
/**
 * 收集叙忆世界书目录的全部文本文件用于无损嵌入 PNG `extensions.narramem.files`。
 * 排除 `_写卡历史/`、`_原卡.json`、`_待转化/` 等内部缓存/待转化临时资料。
 */
async function collectLosslessWorldFiles(worldDir) {
    const files = {};
    let totalBytes = 0;
    async function walk(dir) {
        const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const e of entries) {
            if (e.name === '_写卡历史' || e.name === '_待转化' || e.name.startsWith('.'))
                continue;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
                await walk(full);
            }
            else if (e.isFile()) {
                const rel = path.relative(worldDir, full).replace(/\\/g, '/');
                if (rel === '_原卡.json' || rel === '_导入报告.json')
                    continue;
                const ext = path.extname(rel).toLowerCase();
                if (!ALLOWED_BUNDLE_EXTS.has(ext))
                    continue;
                const text = await readTextSafe(full);
                const bytes = Buffer.byteLength(text, 'utf8');
                if (totalBytes + bytes > MAX_BUNDLE_BYTES)
                    continue;
                files[rel] = text;
                totalBytes += bytes;
            }
        }
    }
    await walk(worldDir);
    return files;
}
/**
 * 将叙忆目录式世界书反向打包为兼容 SillyTavern V2 (`chara`) + V3 (`ccv3`) 的标准 PNG 角色卡：
 * - 在原版酒馆里自带典藏封面、完整世界书条目、开场白与金色「叙忆」标签；
 * - 在 `extensions.narramem.files` 内无损封装全部多文件（含 `变量.md` 与自定义状态栏面板），
 *   分享给任何玩家放进酒馆卡库即可 100% 无损还原开玩！
 */
export async function exportWorldToStPng(worldDir, worldName, coverPng) {
    const cards = await scanWorldCardFiles(worldDir);
    const meta = await readCardMeta(worldDir);
    const losslessFiles = await collectLosslessWorldFiles(worldDir);
    const worldCards = cards.filter((c) => c.type === '世界');
    const charCards = cards.filter((c) => c.type === '角色' && !c.playable);
    const openings = cards.filter((c) => c.stem.startsWith('开场白_') || c.type === '开场白');
    const otherEntries = cards.filter((c) => c.type === '条目' || c.type === '变量' || c.type === '设定');
    const scenario = worldCards.map((c) => c.staticBody).join('\n\n');
    const description = charCards.map((c) => `## ${c.name}\n${c.staticBody}`).join('\n\n');
    const firstMes = openings[0]?.staticBody || `欢迎来到「${worldName}」。`;
    const alternateGreetings = openings.slice(1).map((o) => o.staticBody);
    const entries = otherEntries.map((c, idx) => ({
        id: idx + 1,
        keys: c.tags,
        secondary_keys: [],
        comment: c.name,
        content: c.staticBody,
        constant: Boolean(c.meta?.always === true || String(c.meta?.always || '').toLowerCase() === 'true'),
        selective: false,
        insertion_order: 100 + idx,
        enabled: true,
        position: 'before_char',
    }));
    const rawTags = Array.isArray(meta['标签']) ? meta['标签'].map(String) : [];
    const tags = Array.from(new Set(['叙忆', 'Narramem', ...rawTags.filter((t) => t && t !== '新建')]));
    const cardData = {
        name: worldName,
        description,
        personality: '',
        scenario,
        first_mes: firstMes,
        mes_example: '',
        creator_notes: `${String(meta['简介'] || `叙忆（Narramem）原生结构卡片：${worldName}`)}\n\n[叙忆原生卡 · 原创记忆架构作者：三明月 (sanmingyue)]`,
        system_prompt: '',
        post_history_instructions: '',
        alternate_greetings: alternateGreetings,
        tags,
        creator: String(meta['作者'] || 'Narramem Author'),
        character_version: '1.0',
        character_book: {
            name: worldName,
            entries,
        },
        extensions: {
            narramem: {
                version: 1,
                engine: 'narramem',
                authorCredit: 'Narramem Memory Architecture by 三明月 (sanmingyue)',
                exportedAt: new Date().toISOString(),
                worldBook: path.basename(worldDir),
                worldName,
                files: losslessFiles,
            },
        },
    };
    const v2Payload = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: cardData,
    };
    const v3Payload = {
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: cardData,
    };
    const b64v2 = Buffer.from(JSON.stringify(v2Payload), 'utf8').toString('base64');
    const b64v3 = Buffer.from(JSON.stringify(v3Payload), 'utf8').toString('base64');
    const basePng = await resolveCoverPng(worldDir, coverPng);
    return injectPngTextChunks(basePng, [
        ['chara', b64v2],
        ['ccv3', b64v3],
    ]);
}
//# sourceMappingURL=st-png-exporter.js.map