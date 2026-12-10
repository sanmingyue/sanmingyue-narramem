/**
 * 公历日期/星期/钟点提取与 `day` 自动计算（程序算天，绝不问模型）。
 */

export function parseDateIso(raw: string, fallbackYear = 0): string | null {
  const s = String(raw || '');
  const full = /(\d{4})[年\-/.](\d{1,2})[月\-/.](\d{1,2})/.exec(s);
  let y = 0;
  let mo = 0;
  let d = 0;
  if (full) {
    y = Number.parseInt(full[1]!, 10);
    mo = Number.parseInt(full[2]!, 10);
    d = Number.parseInt(full[3]!, 10);
  } else {
    const md = /(?<!\d)(\d{1,2})[月\-/.](\d{1,2})(?!\d)/.exec(s);
    if (!md || !fallbackYear) return null;
    y = fallbackYear;
    mo = Number.parseInt(md[1]!, 10);
    d = Number.parseInt(md[2]!, 10);
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  const mm = String(mo).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  return `${y}-${mm}-${dd}`;
}

export function extractClock(raw: string): string {
  const m = /(\d{1,2}[：:]\d{2})/.exec(String(raw || ''));
  return m ? m[1]!.replace('：', ':') : '';
}

export function extractWeekday(raw: string): string {
  const m = /星期[一二三四五六日天]/.exec(String(raw || ''));
  return m ? m[0] : '';
}

export function calcDayNumber(currentIso: string | null, startIso: string | null): number | null {
  if (!currentIso || !startIso) return null;
  const t1 = Date.parse(`${currentIso}T00:00:00Z`);
  const t0 = Date.parse(`${startIso}T00:00:00Z`);
  if (Number.isNaN(t1) || Number.isNaN(t0)) return null;
  return Math.floor((t1 - t0) / 86_400_000) + 1;
}

const DATE_DIRTY_RE = /沿用上一轮|新增以下|同上|无新增|保持不变|无需新增|没有新增|日期表如下|以下为新增/;
const MD_SEP_CELL_RE = /^[\-\s:]+$/;
const BLANK_VAL_SET = new Set(['', '无', '—', '-', '没有', '空', 'none', 'None']);

/**
 * 过滤模型写进【日期表】的表头、分隔线、套话与缺日期脏行，合法时返回 { event, dateStr }。
 */
export function cleanDateTableRow(rawLine: string): { event: string; dateStr: string } | null {
  const s = String(rawLine || '').trim();
  if (!s.includes('|')) return null;
  const cells = s
    .replace(/^\|+|\|+$/g, '')
    .split('|')
    .map((x) => x.trim());
  if (cells.length < 2) return null;
  const event = cells[0] || '';
  const dateStr = cells[1] || '';
  if (BLANK_VAL_SET.has(event) || BLANK_VAL_SET.has(dateStr)) return null;
  if (MD_SEP_CELL_RE.test(event) || MD_SEP_CELL_RE.test(dateStr)) return null;
  if (['事件', '里程碑', '事项'].includes(event) && ['日期', '时间', '第几天'].includes(dateStr)) {
    return null;
  }
  if (DATE_DIRTY_RE.test(event)) return null;
  return { event, dateStr };
}

/**
 * 喂给写手前，给 `## 日期表` 每行自动附带程序算好的距今括号（就是今天 / N天前 / 还剩N天），不改盘上原文件。
 */
export function annotateDateTableWithRelative(tableText: string, nowDateRaw: string): string {
  if (!String(tableText || '').trim()) return tableText || '';
  const nowIso = parseDateIso(nowDateRaw);
  if (!nowIso) return tableText;
  const nowYear = Number.parseInt(nowIso.slice(0, 4), 10);
  const nowTs = Date.parse(`${nowIso}T00:00:00Z`);
  if (Number.isNaN(nowTs)) return tableText;

  const out: string[] = [];
  for (const ln of tableText.split(/\r?\n/)) {
    const s = ln.trim();
    if (!s.startsWith('|') || !s.slice(1).includes('|')) {
      out.push(ln);
      continue;
    }
    const cells = s
      .replace(/^\|+|\|+$/g, '')
      .split('|')
      .map((x) => x.trim());
    if (cells.length < 2 || MD_SEP_CELL_RE.test(cells[0] || '') || ['事件', '里程碑', '事项'].includes(cells[0] || '')) {
      out.push(ln);
      continue;
    }
    const ev = cells[0] || '';
    const dt = cells[1] || '';
    if (DATE_DIRTY_RE.test(ev)) continue;
    const dIso = parseDateIso(dt, nowYear);
    if (dIso && !/（(?:就是今天|\d+天前|还剩\d+天)）/.test(dt)) {
      const dTs = Date.parse(`${dIso}T00:00:00Z`);
      if (!Number.isNaN(dTs)) {
        const diff = Math.floor((nowTs - dTs) / 86_400_000);
        const tag = diff === 0 ? '就是今天' : diff > 0 ? `${diff}天前` : `还剩${-diff}天`;
        cells[1] = `${dt}（${tag}）`;
      }
    }
    out.push(`| ${cells.join(' | ')} |`);
  }
  return out.join('\n');
}

export function annotateSceneDateTable(sceneRaw: string, nowDateRaw: string): string {
  if (!sceneRaw || !sceneRaw.includes('## 日期表')) return sceneRaw;
  const idx = sceneRaw.indexOf('## 日期表');
  const head = sceneRaw.slice(0, idx);
  const tail = sceneRaw.slice(idx);
  return head + annotateDateTableWithRelative(tail, nowDateRaw);
}
