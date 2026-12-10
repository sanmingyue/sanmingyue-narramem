import { OAI_BODY_TOOL_NAME } from './oai-pack.js';

export interface ToolCallLike {
  function: {
    name: string;
    arguments: string;
  };
}

export interface ExtractedBodyResult {
  body: string;
  truncated: boolean;
  source: 'turn_body' | 'salvaged' | 'content' | 'empty';
}

function unescapePartialJsonString(raw: string): string {
  // 去掉尾部可能半截的孤立反斜杠
  const safe = raw.endsWith('\\') ? raw.slice(0, -1) : raw;
  return safe
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

/**
 * 从写手/叙忆输出中提取最终正文（1:1 移植 `oai_extract` + `oai_truncated`）：
 * 1. 优先解析 `turn_body` 工具调用的完整 JSON `content`；
 * 2. 若输出在半路被截断导致 JSON 不合法，使用正则抢救半截字符串并反转义，同时标记 `truncated: true`；
 * 3. 无 `turn_body` 调用时回退取 `rawContent`（兼容玩家 ST 预设纯流式模式）。
 */
export function extractOaiBody(
  rawContent: string,
  toolCalls: ToolCallLike[] = [],
  deliverToolName = OAI_BODY_TOOL_NAME,
): ExtractedBodyResult {
  const bodyCall = toolCalls.find((tc) => tc.function?.name === deliverToolName);
  if (bodyCall) {
    const argsRaw = String(bodyCall.function.arguments || '').trim();
    try {
      const parsed = JSON.parse(argsRaw);
      if (parsed && typeof parsed.content === 'string') {
        return { body: parsed.content, truncated: false, source: 'turn_body' };
      }
    } catch {
      // JSON 半截截断抢救：匹配 `"content"\s*:\s*"(.*)` 直到末尾（考虑转义引号）
      const m = /"content"\s*:\s*"((?:\\.|[^"\\])*)/.exec(argsRaw);
      if (m && m[1]) {
        const salvaged = unescapePartialJsonString(m[1]).trim();
        if (salvaged) {
          return { body: salvaged, truncated: true, source: 'salvaged' };
        }
      }
    }
  }

  const trimmed = String(rawContent || '').trim();
  if (trimmed) {
    return { body: trimmed, truncated: false, source: 'content' };
  }
  return { body: '', truncated: false, source: 'empty' };
}

/**
 * 落盘原稿轻清洗：仅剥离 HTML 注释与旧式冲突标签（MVU / StatusBlock），
 * 完整保留 `<thinking>` / `<details>` / `<content>` / 剧情选项 / 剧场等标签，
 * 供前端最新一楼执行玩家自己的全部 ST 正则美化渲染。
 */
export function scrubForStorage(text: string): string {
  let out = String(text || '');
  out = out.replace(/<!--[\s\S]*?-->/g, '');
  out = out.replace(/<(UpdateVariable|StatusBlock)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  out = out.replace(/<(UpdateVariable|StatusBlock)\b[^>]*>[\s\S]*$/gi, '');
  out = out.replace(/<StatusPlaceHolderImpl\s*\/?>/gi, '');
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 记忆/历史清本清洗（供叙忆后台、下一轮前文、以及非最新历史楼层纯净阅读使用）：
 * - 剥离 HTML 注释 <!-- --> 与思考标签 <thinking>/<thought>/<reasoning>（含截断未闭合块）；
 * - 剥离玩家 ST 预设常见尾部非正文折叠块（如 <details><summary>小总结</summary>...</details>）；
 * - 兼容 <content>...</content> 完整包裹，以及 ST Assistant Prefill 导致的“仅有闭合 </content>”续写场景。
 */
export function scrubBodyNotes(text: string): string {
  let out = String(text || '');
  out = out.replace(/<!--[\s\S]*?-->/g, '');
  // 剥离思考/CoT/分析块（含截断未闭合块）
  out = out.replace(/<(thinking|thought|reasoning|think|cot|analysis)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  out = out.replace(/<(thinking|thought|reasoning|think|cot|analysis)\b[^>]*>[\s\S]*$/gi, '');
  // 剥离第三方预设/旧卡误吐的 MVU / 旧状态栏标签壳
  out = out.replace(/<(UpdateVariable|StatusBlock)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  out = out.replace(/<(UpdateVariable|StatusBlock)\b[^>]*>[\s\S]*$/gi, '');
  out = out.replace(/<StatusPlaceHolderImpl\s*\/?>/gi, '');
  out = out.trim();

  // 优先处理 <content> 标签（完整包裹 or Prefill 续写只输出 </content>）
  const fullContent = /<content>\s*([\s\S]*?)\s*<\/content>/i.exec(out);
  if (fullContent && fullContent[1]) {
    out = fullContent[1];
  } else {
    const closeIdx = out.search(/<\/content>/i);
    if (closeIdx >= 0) {
      // 典型 ST 预设 Prefill "<content>" 场景：只取闭合标签前的正文，丢弃其后附属总结块
      out = out.slice(0, closeIdx).replace(/^<content>\s*/i, '');
    } else {
      out = out.replace(/^<content>\s*/i, '');
    }
  }

  // 剥离残余 <details>...</details> 非正文小总结/状态折叠块（含被截断的尾部未闭合块）
  out = out.replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '');
  out = out.replace(/<details\b[^>]*>[\s\S]*$/gi, '');

  return out.replace(/\n{3,}/g, '\n\n').trim();
}
