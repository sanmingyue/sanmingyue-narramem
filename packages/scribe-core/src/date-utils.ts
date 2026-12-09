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
