import { describe, expect, it } from 'vitest';
import {
  annotateSceneDateTable,
  calcDayNumber,
  cleanDateTableRow,
  extractClock,
  inputHasMeta,
  keepOnlyBlocks,
  parseBlocks,
  parseDateIso,
  parseFields,
  parseStaleSlices,
  planSoloScribeSlices,
  SCENE_FIELDS,
  setSection,
  getSection,
} from './index.js';

describe('M06 @narramem/scribe-core (Fault-Tolerant Parser & Solo Slice Planner)', () => {
  it('parses markdown-decorated blocks and protects multi-line sub-items with field whitelists', () => {
    const raw = `
### 【场景】
时间：2026年4月3日 星期五 21:30
地点：后山竹屋
在场：洛尘、林晚
现在：雨声渐歇，灯火微晃。
各人：
  洛尘：靠在门框边
  林晚：擦拭长剑

**【性爱现场】** 无

- 【角色·林晚】
此刻：把剑归鞘
对他：表面冷淡，心里已松动
`;
    const blocks = parseBlocks(raw);
    expect(Object.keys(blocks)).toEqual(['场景', '性爱现场', '角色·林晚']);
    expect(blocks['性爱现场']?.[0]).toBe('无');

    const scene = parseFields(blocks['场景']![0]!, SCENE_FIELDS);
    expect(scene['地点']).toBe('后山竹屋');
    // 多行子项「洛尘：...」「林晚：...」必须保留在「各人」里，绝不被吞成新键！
    expect(scene['各人']).toContain('洛尘：靠在门框边');
    expect(scene['各人']).toContain('林晚：擦拭长剑');
    expect('洛尘' in scene).toBe(false);

    // 跨片防打架过滤
    const onlyChars = keepOnlyBlocks(raw, ['角色·', '新出场'], ['场景']);
    expect(onlyChars).toContain('【角色·林晚】');
    expect(onlyChars).not.toContain('【场景】');
  });

  it('parses dates/clocks, computes day numbers, and updates markdown sections cleanly', () => {
    const d0 = parseDateIso('2026年4月1日 星期三 21:00');
    const d1 = parseDateIso('2026-04-05 08:15');
    expect(d0).toBe('2026-04-01');
    expect(d1).toBe('2026-04-05');
    expect(extractClock('2026年4月1日 21：05')).toBe('21:05');
    expect(calcDayNumber(d1, d0)).toBe(5);

    const doc = '## 人设\n旧人设\n\n## 当前\n旧当前\n';
    const next = setSection(doc, '当前', '新当前');
    expect(getSection(next, '人设')).toBe('旧人设');
    expect(getSection(next, '当前')).toBe('新当前');
  });

  it('plans 1/2/3/4 solo slices accurately and supports partial retry slice filtering', () => {
    expect(planSoloScribeSlices({ hasVars: false, tier: 1, appearedNpcNames: ['林晚'] }).map((s) => s.name)).toEqual([
      '全量',
    ]);
    expect(planSoloScribeSlices({ hasVars: true, tier: 1, appearedNpcNames: ['林晚'] }).map((s) => s.name)).toEqual([
      '记数',
      '记录',
    ]);
    expect(
      planSoloScribeSlices({ hasVars: true, tier: 1, appearedNpcNames: ['A', 'B', 'C', 'D'] }).map((s) => s.name),
    ).toEqual(['记数', '记档', '记人']);
    expect(
      planSoloScribeSlices({
        hasVars: true,
        tier: 1,
        appearedNpcNames: ['A', 'B', 'C', 'D', 'E', 'F'],
      }).map((s) => s.name),
    ).toEqual(['记数', '记档', '记人甲', '记人乙']);

    expect(parseStaleSlices('叙忆·记数没跑成｜缺:记数')).toEqual(['记数']);
    expect(inputHasMeta('（帮我加快节奏）推门进去')).toBe(true);
    expect(inputHasMeta('推门进去')).toBe(false);
  });

  it('filters dirty date-table lines and annotates relative spans without mutating disk format', () => {
    expect(cleanDateTableRow('沿用上一轮的日期表，新增以下几行：|')).toBeNull();
    expect(cleanDateTableRow('| 事件 | 日期 | 第几天 |')).toBeNull();
    expect(cleanDateTableRow('|---|---|---|')).toBeNull();
    expect(cleanDateTableRow('初遇林晚 | 2026年4月1日')).toEqual({
      event: '初遇林晚',
      dateStr: '2026年4月1日',
    });

    const scene = [
      '---',
      'date: 2026-04-05',
      '---',
      '雨夜。',
      '',
      '## 日期表',
      '',
      '| 事件 | 日期 | 第几天 |',
      '|---|---|---|',
      '| 沿用上一轮的日期表，新增以下几行： |  |  |',
      '| 初遇林晚 | 2026年4月1日 | 1 |',
      '| 约定再会 | 2026年4月10日 | 10 |',
      '| 今日比试 | 2026年4月5日 | 5 |',
    ].join('\n');
    const annotated = annotateSceneDateTable(scene, '2026-04-05');
    expect(annotated).not.toContain('沿用上一轮');
    expect(annotated).toContain('2026年4月1日（4天前）');
    expect(annotated).toContain('2026年4月10日（还剩5天）');
    expect(annotated).toContain('2026年4月5日（就是今天）');
  });
});
