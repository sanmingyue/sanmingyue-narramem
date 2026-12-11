import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  buildAlwaysWorldPrefix,
  cutOpening,
  matchWorldHits,
  openingParts,
  parseStPngCard,
  parseWorldCardDoc,
  splitFront,
  subUser,
} from './index.js';

describe('M03 @narramem/world-core', () => {
  it('parses frontmatter, cuts ## 开局 cleanly, and protects {{user}} replacement', () => {
    const raw = `---
type: 角色
name: 林晚
summary: 宗门大师姐
tags: [大师姐, 竹屋]
xp:
  - 黑丝
---
<林晚_基础信息>
剑修，居于后山竹屋，常与{{user}}切磋。
</林晚_基础信息>

## 开局
【人物TAG·林晚】
头发：long black hair
`;
    const { meta, body } = splitFront(raw);
    expect(meta.type).toBe('角色');
    expect(meta.tags).toEqual(['大师姐', '竹屋']);
    expect(meta.xp).toEqual(['黑丝']);
    expect(cutOpening(body)).not.toContain('long black hair');
    expect(subUser(cutOpening(body), '洛尘')).toContain('常与洛尘切磋');
    expect(() => subUser('hi', '{{user}}')).toThrow(/占位符/);

    const openRaw = `---
type: 开场白
name: 雨夜初遇
---
这是给玩家看的开场白简介。
---
\`后山竹屋 · 2026年4月1日 · 星期三 · 21:00\`

雨点敲打着屋檐，{{user}}推开了门。

## 开局
【场景】
时间：2026年4月1日 星期三 21:00
地点：后山竹屋
在场：洛尘、林晚
`;
    const parts = openingParts(openRaw);
    expect(parts.note).toBe('这是给玩家看的开场白简介。');
    expect(parts.body).toContain('雨点敲打着屋檐');
    expect(parts.body).not.toContain('【场景】');
    expect(parts.openingBlock).toContain('【场景】');
  });

  it('matches world entries with strict two-track mutual exclusion (当: ignores tags)', () => {
    const cards = [
      parseWorldCardDoc('世界.md', '---\ntype: 世界\nname: 九洲\n---\n灵气复苏。'),
      parseWorldCardDoc('林晚.md', '---\ntype: 角色\nname: 林晚\nsummary: 剑修\n---\n人设正文'),
      parseWorldCardDoc('身份.md', '---\ntype: 角色\nname: {{user}}\nplayable: true\n---\n主角身份'),
      parseWorldCardDoc('秘境.md', '---\ntype: 条目\nname: 秘境开启\ntags: [秘境]\n当: 阶段 是 秘境\n---\n秘境规则'),
      parseWorldCardDoc('竹屋.md', '---\ntype: 条目\nname: 后山竹屋\ntags: [竹屋]\n---\n竹屋陈设'),
      parseWorldCardDoc('情欲.md', '---\ntype: 肉欲\nname: 温泉\ntags: [温泉]\n---\n雾气氤氲'),
    ];

    const prefix = buildAlwaysWorldPrefix(cards, '洛尘');
    expect(prefix).toContain('灵气复苏');
    expect(prefix).toContain('- 林晚：剑修');
    // playable 身份卡不进入 NPC 名册
    expect(prefix).not.toContain('{{user}}');

    // 输入提到「秘境」，但变量 阶段=日常，因为有 `当:` 所以必须忽略 tags 不命中！
    const r1 = matchWorldHits(cards, '听说秘境和竹屋和温泉都开了', { 阶段: '日常' }, 1);
    expect(r1.hits.map((h) => h.name)).toEqual(['后山竹屋']);

    // 切到 阶段=秘境 且 tier=2，三条全命中
    const r2 = matchWorldHits(cards, '去竹屋和温泉', { 阶段: '秘境' }, 2);
    expect(r2.hits.map((h) => h.name)).toEqual(['秘境开启', '后山竹屋', '温泉']);
  });

  it('parses SillyTavern V3 PNG cards stored in compressed iTXt chunks', () => {
    const payload = Buffer.from(
      JSON.stringify({
        spec: 'chara_card_v3',
        data: {
          name: '云栖茶坊',
          description: '山腰古茶坊',
          first_mes: '推门进来吧，{{user}}。',
        },
      }),
      'utf8',
    ).toString('base64');
    const comp = zlib.deflateSync(Buffer.from(payload, 'utf8'));
    const itxtData = Buffer.concat([
      Buffer.from('ccv3', 'latin1'),
      Buffer.from([0, 1, 0, 0, 0]),
      comp,
    ]);
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(itxtData.length, 0);
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      lenBuf,
      Buffer.from('iTXt', 'ascii'),
      itxtData,
      Buffer.alloc(4),
      Buffer.from([0, 0, 0, 0]),
      Buffer.from('IEND', 'ascii'),
      Buffer.alloc(4),
    ]);

    const parsed = parseStPngCard(png);
    expect(parsed.spec).toBe('v3');
    expect(parsed.name).toBe('云栖茶坊');
    expect(parsed.firstMes).toContain('{{user}}');
  });
});
