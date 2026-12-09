/**
 * 正文排版、流式藏信号、气泡/标记行渲染、对话引号高光与中文切句工具（M09 + 5B 增强版）。
 */

export interface FrontendBodyStyleRule {
  认: string;
  藏?: boolean;
  画?:
    | string
    | {
        样式: '气泡' | '标记';
        名?: string;
        标?: string;
        话?: string;
        头像?: string;
      };
}

export type RenderedParagraph =
  | { kind: 'text'; text: string }
  | { kind: 'bubble'; speaker: string; text: string }
  | { kind: 'mark'; badge: string; text: string };

export type InlineProseToken =
  | { kind: 'plain'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'em'; text: string };

export function splitStampAndBody(text: string): { stamp: string; rest: string } {
  const lines = String(text || '').trim().split('\n');
  const first = (lines[0] || '').trim();
  const m = /^`([^`\n]+)`$/.exec(first);
  if (m) {
    return { stamp: m[1]!, rest: lines.slice(1).join('\n').trim() };
  }
  return { stamp: '', rest: String(text || '').trim() };
}

/**
 * 流式输出期间预隐藏 `藏: true` 的正则块与未闭合信号/第三方预设杂壳，避免用户看到闪烁的技术标记。
 */
export function hideStreamingBodySignals(text: string, rules: FrontendBodyStyleRule[] = []): string {
  let out = String(text || '');
  out = out.replace(/<(thinking|thought|reasoning|think|cot|analysis|details|UpdateVariable|StatusBlock)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  out = out.replace(/<(thinking|thought|reasoning|think|cot|analysis|details|UpdateVariable|StatusBlock)\b[^>]*>[\s\S]*$/gi, '');
  out = out.replace(/<StatusPlaceHolderImpl\s*\/?>/gi, '');
  out = out.replace(/^<content>\s*/i, '').replace(/<\/content>[\s\S]*$/i, '');

  for (const r of rules) {
    if (!r || !r.藏 || !r.认) continue;
    try {
      const re = new RegExp(r.认, 'gim');
      out = out.replace(re, '');
    } catch {
      // ignore invalid regex
    }
  }
  return out.replace(/\n{3,}/g, '\n\n');
}

/**
 * 安全内联分词：自动高亮中文/日式引号对话（“...”/「...」/『...』）与 *强调*，全程零 v-html 杜绝 XSS。
 */
export function tokenizeProseInline(text: string): InlineProseToken[] {
  const s = String(text || '');
  if (!s) return [];
  const re = /(“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|\*[^*\n]{1,60}\*)/g;
  const out: InlineProseToken[] = [];
  let last = 0;
  for (const m of s.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) {
      out.push({ kind: 'plain', text: s.slice(last, idx) });
    }
    const token = m[0];
    if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      out.push({ kind: 'em', text: token.slice(1, -1) });
    } else {
      out.push({ kind: 'quote', text: token });
    }
    last = idx + token.length;
  }
  if (last < s.length) {
    out.push({ kind: 'plain', text: s.slice(last) });
  }
  return out;
}

/**
 * 定稿渲染器：先应用 `藏: true` 清洗，再按 `画` 规则把匹配行渲染为聊天气泡 `.nm-bubble` 或标记块 `.nm-mark`。
 */
export function renderStyledBlocks(text: string, rules: FrontendBodyStyleRule[] = []): RenderedParagraph[] {
  const cleaned = hideStreamingBodySignals(text, rules).trim();
  if (!cleaned) return [];

  const drawRules = rules
    .filter((r) => r && !r.藏 && r.认 && r.画)
    .map((r) => {
      try {
        return { rule: r, re: new RegExp(r.认, 'i') };
      } catch {
        return null;
      }
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const out: RenderedParagraph[] = [];
  for (const block of cleaned.split(/\n{2,}/)) {
    const trimmed = block.trim();
    if (!trimmed) continue;

    let matched = false;
    for (const { rule, re } of drawRules) {
      const m = re.exec(trimmed);
      if (!m) continue;
      const draw = rule.画!;
      if (typeof draw === 'object' && draw.样式 === '气泡') {
        const speaker = (draw.名 || m[1] || '消息').replace(/\$(\d+)/g, (_, i) => m[Number(i)] || '');
        const msg = (draw.话 || m[2] || m[0]).replace(/\$(\d+)/g, (_, i) => m[Number(i)] || '');
        out.push({ kind: 'bubble', speaker: speaker.trim(), text: msg.trim() });
        matched = true;
        break;
      }
      if (typeof draw === 'object' && draw.样式 === '标记') {
        const badge = (draw.标 || m[1] || '提示').replace(/\$(\d+)/g, (_, i) => m[Number(i)] || '');
        const msg = (draw.话 || m[2] || m[0]).replace(/\$(\d+)/g, (_, i) => m[Number(i)] || '');
        out.push({ kind: 'mark', badge: badge.trim(), text: msg.trim() });
        matched = true;
        break;
      }
    }
    if (!matched) {
      out.push({ kind: 'text', text: trimmed });
    }
  }
  return out;
}

/**
 * 将一段正文按中文句末标点切分为可供「挑句收藏 / 挑句特写(zoom)」点击的句子数组。
 */
export function splitParagraphSentences(paragraph: string): string[] {
  const s = String(paragraph || '').trim();
  if (!s) return [];
  const matches = s.match(/[^。！？!?…\n]+[。！？!?…”」』]*|\n+/g);
  if (!matches) return [s];
  return matches.map((x) => x.trim()).filter(Boolean);
}

export function splitBodyParagraphs(body: string): string[] {
  return String(body || '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}
