import { evalCondition, type VarState } from '@narramem/vars-core';
import { isTruthyMeta, namesIn, splitFront, splitTwoHalves, subUser } from './frontmatter.js';

export const NON_SETTING_DIRS = new Set(['素材', '脚本', '面板', '种子', '外观']);

export interface WorldCardDoc {
  relPath: string;     // 如 "世界.md" 或 "英雄/阿狸.md"
  stem: string;        // 去后缀文件名
  type: string;        // 世界 / 角色 / 条目 / 肉欲 / 开场白 / 变量 / 推进 / 场外 / 外观
  name: string;
  summary: string;
  tags: string[];
  when: string[];
  playable: boolean;
  xp: string[];
  meta: Record<string, any>;
  staticBody: string;
  openingBlock: string;
}

export function parseWorldCardDoc(relPath: string, rawText: string): WorldCardDoc {
  const { meta, body } = splitFront(rawText);
  const { staticBody, openingBlock } = splitTwoHalves(body);
  const base = relPath.split(/[\\/]/).pop() || relPath;
  const stem = base.replace(/\.md$/i, '');
  const rawWhen = meta['当'];
  const when =
    rawWhen === undefined || rawWhen === null || rawWhen === ''
      ? []
      : Array.isArray(rawWhen)
        ? rawWhen.map(String)
        : [String(rawWhen)];

  return {
    relPath: relPath.replace(/\\/g, '/'),
    stem,
    type: String(meta.type || '').trim(),
    name: String(meta.name || stem).trim(),
    summary: String(meta.summary || '').trim(),
    tags: namesIn(meta.tags),
    when,
    playable: isTruthyMeta(meta.playable),
    xp: namesIn(meta.xp),
    meta,
    staticBody,
    openingBlock,
  };
}

/**
 * 拼装常驻 `<世界观>` + 无路径角色名册（放进稳定缓存前缀，每轮字节不变）。
 */
export function buildAlwaysWorldPrefix(cards: WorldCardDoc[], userRole: string): string {
  const worldParts: string[] = [];
  const rosterLines: string[] = [];

  for (const c of cards) {
    if (c.type === '世界' && c.staticBody) {
      worldParts.push(`### ${c.name}\n${c.staticBody}`);
    } else if (c.type === '角色' && !c.playable) {
      const desc = c.summary ? `：${c.summary}` : '';
      rosterLines.push(`- ${c.name}${desc}`);
    }
  }

  const blocks: string[] = [];
  if (worldParts.length > 0) {
    blocks.push(`<世界观>\n${worldParts.join('\n\n')}\n</世界观>`);
  }
  if (rosterLines.length > 0) {
    blocks.push(`<角色名册>\n${rosterLines.join('\n')}\n</角色名册>`);
  }
  return subUser(blocks.join('\n\n'), userRole);
}

/**
 * 双轨互斥世界书触发器（1:1 移植 `world_hits`）：
 * - 仅匹配 `type` 为 `条目` 或 `肉欲`；
 * - 有 `当:` 时**纯按变量条件判断**（完全忽略 `tags`）；
 * - 无 `当:` 时按 `tags` + `name` 字面命中 `textBlob`（用户输入 + 去掉日期表的 sceneNow）。
 */
export function matchWorldHits(
  cards: WorldCardDoc[],
  textBlob: string,
  varState: VarState = {},
  tier = 1,
): { hits: WorldCardDoc[]; conditionErrors: string[] } {
  const hits: WorldCardDoc[] = [];
  const conditionErrors: string[] = [];
  const hay = String(textBlob || '');

  for (const c of cards) {
    if (c.type !== '条目' && c.type !== '肉欲') continue;
    if (c.type === '肉欲' && tier < 2) continue;

    if (c.when.length > 0) {
      const res = evalCondition(c.when, varState, { unknownAsTrue: true });
      conditionErrors.push(...res.errors.map((e) => `${c.relPath}: ${e}`));
      if (res.ok) hits.push(c);
      continue;
    }

    const keys = [...c.tags, c.name].filter(Boolean);
    if (keys.some((k) => hay.includes(k))) {
      hits.push(c);
    }
  }

  return { hits, conditionErrors };
}
