/**
 * 程序挑记忆（bigram 重叠 >= 2 + 最近 2 条）与知情表 >40 行分层过滤。
 */

export function extractBigrams(text: string): Set<string> {
  const clean = String(text || '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '');
  const set = new Set<string>();
  for (let i = 0; i < clean.length - 1; i++) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

export function hasBigramOverlap(line: string, queryGrams: Set<string>, minNeed = 2): boolean {
  if (queryGrams.size === 0) return false;
  const grams = extractBigrams(line);
  let hit = 0;
  for (const g of grams) {
    if (queryGrams.has(g)) {
      hit++;
      if (hit >= minNeed) return true;
    }
  }
  return false;
}

export interface MemoryItem {
  id: string;        // 如 T005
  summary: string;   // 速查行
  detail: string;    // 第一人称详细记忆
}

/**
 * 为在场角色自动挑出本轮需要展开的详细记忆：
 * - 始终保留最近 `keepRecent`（默认 2）条；
 * - 外加与本轮输入/场景有 >= 2 个 bigram 重叠的历史记忆（按相关性/时间去重）。
 */
export function pickRelevantMemories(
  items: MemoryItem[],
  queryText: string,
  keepRecent = 2,
  maxTotal = 6,
): MemoryItem[] {
  if (items.length === 0) return [];
  const queryGrams = extractBigrams(queryText);
  const pickedIds = new Set<string>();
  const picked: MemoryItem[] = [];

  // 1. 先保底最近 keepRecent 条
  const recent = items.slice(-keepRecent);
  for (const it of recent) {
    pickedIds.add(it.id);
    picked.push(it);
  }

  // 2. 扫更早记忆找 bigram 重叠
  for (const it of items.slice(0, Math.max(0, items.length - keepRecent))) {
    if (picked.length >= maxTotal) break;
    if (pickedIds.has(it.id)) continue;
    if (hasBigramOverlap(`${it.summary} ${it.detail}`, queryGrams, 2)) {
      pickedIds.add(it.id);
      picked.push(it);
    }
  }

  // 保持原始时间顺序
  const orderMap = new Map(items.map((it, idx) => [it.id, idx]));
  return picked.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
}

/**
 * 知情表超过 `threshold`（默认 40）行时，仅保留与在场人物、连锁人物或本轮输入提及相关的行，
 * 避免百轮长局知情表撑爆写手上下文。
 */
export function filterKnowingForWriter(
  knowingMd: string,
  focusNames: string[],
  inputText: string,
  threshold = 40,
): string {
  const lines = String(knowingMd || '').split(/\r?\n/);
  const dataRows = lines.filter((l) => l.trim().startsWith('|') && !/^\|\s*-+/.test(l.trim()));
  if (dataRows.length <= threshold) return knowingMd;

  const focus = new Set(focusNames.filter(Boolean));
  const inputGrams = extractBigrams(inputText);

  const kept: string[] = [];
  let rowIndex = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith('|') || /^\|\s*-+/.test(t)) {
      kept.push(line);
      continue;
    }
    rowIndex++;
    // 保留表头
    if (rowIndex === 1) {
      kept.push(line);
      continue;
    }
    const hitFocus = [...focus].some((name) => t.includes(name));
    if (hitFocus || hasBigramOverlap(t, inputGrams, 2)) {
      kept.push(line);
    }
  }
  return kept.join('\n');
}
