import zlib from 'node:zlib';

export interface ParsedStCard {
  spec: 'v2' | 'v3' | 'unknown';
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMes: string;
  alternateGreetings: string[];
  characterBook?: {
    name?: string;
    entries: Array<{
      keys: string[];
      content: string;
      comment?: string;
      constant?: boolean;
      enabled?: boolean;
    }>;
  };
  extensions: Record<string, unknown>;
  /** 自动侦测出的老生态特征（供 M11 转化工坊与用户提示使用） */
  legacyFeatures: {
    hasMvu: boolean;
    hasEjs: boolean;
    hasRegexScripts: boolean;
    hasTavernHelperScripts: boolean;
    notes: string[];
  };
  raw: Record<string, unknown>;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodePngTextChunks(buf: Buffer): Record<string, string> {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('不是有效的 PNG 文件');
  }
  const out: Record<string, string> = {};
  let offset = 8;

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > buf.length) break;

    const chunkData = buf.subarray(dataStart, dataEnd);
    if (type === 'tEXt') {
      const nul = chunkData.indexOf(0);
      if (nul > 0) {
        const keyword = chunkData.subarray(0, nul).toString('latin1');
        const value = chunkData.subarray(nul + 1).toString('latin1');
        out[keyword] = value;
      }
    } else if (type === 'zTXt') {
      const nul = chunkData.indexOf(0);
      if (nul > 0 && nul + 2 <= chunkData.length) {
        const keyword = chunkData.subarray(0, nul).toString('latin1');
        try {
          const inflated = zlib.inflateSync(chunkData.subarray(nul + 2));
          out[keyword] = inflated.toString('utf8');
        } catch {
          // ignore malformed zTXt
        }
      }
    } else if (type === 'iTXt') {
      // iTXt: keyword \0 compressionFlag(1) compressionMethod(1) languageTag \0 translatedKeyword \0 text
      const nul1 = chunkData.indexOf(0);
      if (nul1 > 0 && nul1 + 3 <= chunkData.length) {
        const keyword = chunkData.subarray(0, nul1).toString('latin1');
        const compFlag = chunkData[nul1 + 1] || 0;
        const nul2 = chunkData.indexOf(0, nul1 + 3);
        const nul3 = nul2 >= 0 ? chunkData.indexOf(0, nul2 + 1) : -1;
        if (nul3 >= 0 && nul3 + 1 <= chunkData.length) {
          const rawVal = chunkData.subarray(nul3 + 1);
          try {
            out[keyword] = compFlag === 1 ? zlib.inflateSync(rawVal).toString('utf8') : rawVal.toString('utf8');
          } catch {
            // ignore malformed iTXt
          }
        }
      }
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4; // skip CRC
  }
  return out;
}

export function detectLegacyFeatures(rawJsonStr: string, extensions: Record<string, unknown>): ParsedStCard['legacyFeatures'] {
  const hasMvu = /\[initvar\]|<UpdateVariable>|stat_data|_\.set\s*\(|_\.assign\s*\(/i.test(rawJsonStr);
  const hasEjs = /<%[_=-]?[\s\S]*?%>|getvar\s*\(/i.test(rawJsonStr);
  const regexScripts = Array.isArray((extensions as any)?.regex_scripts) && (extensions as any).regex_scripts.length > 0;
  const helperScripts = Boolean((extensions as any)?.tavern_helper || (extensions as any)?.TavernHelper || /TavernHelper|triggerSlash|eventOn/.test(rawJsonStr));

  const notes: string[] = [];
  if (hasMvu) notes.push('检测到 MVU 变量体系（建议经叙忆写卡工坊转为 变量.md 结构化变量树 + ## 怎么变）');
  if (hasEjs) notes.push('检测到 EJS 模板条件脚本（建议拆为独立 type: 条目 + Frontmatter 当: 条件触发）');
  if (regexScripts) notes.push('检测到卡内正则 regex_scripts（可转为 _卡片信息.json 的 正文样式 规则）');
  if (helperScripts) notes.push('检测到酒馆助手脚本（可转为沙箱 面板: + window.酒馆 能力桥）');

  return {
    hasMvu,
    hasEjs,
    hasRegexScripts: regexScripts,
    hasTavernHelperScripts: helperScripts,
    notes,
  };
}

/**
 * 解析 SillyTavern V2 (`chara`) / V3 (`ccv3`) PNG 角色卡，提取核心设定并自动标注 MVU/EJS/正则/脚本特征。
 */
export function parseStPngCard(pngBuffer: Buffer): ParsedStCard {
  const chunks = decodePngTextChunks(pngBuffer);
  const b64 = chunks['ccv3'] || chunks['chara'];
  if (!b64) {
    throw new Error('PNG 中未找到 SillyTavern 角色卡数据（缺少 ccv3 / chara 块）');
  }
  const rawJsonStr = Buffer.from(b64, 'base64').toString('utf8');
  const raw = JSON.parse(rawJsonStr) as Record<string, any>;
  const data = (raw.data && typeof raw.data === 'object' ? raw.data : raw) as Record<string, any>;
  const spec: ParsedStCard['spec'] =
    raw.spec === 'chara_card_v3' || Boolean(chunks['ccv3'])
      ? 'v3'
      : raw.spec === 'chara_card_v2' || Boolean(raw.data)
        ? 'v2'
        : 'unknown';

  const extensions = (data.extensions && typeof data.extensions === 'object' ? data.extensions : {}) as Record<
    string,
    unknown
  >;

  const bookRaw = data.character_book;
  let characterBook: ParsedStCard['characterBook'];
  const rawEntries = bookRaw
    ? Array.isArray(bookRaw.entries)
      ? bookRaw.entries
      : bookRaw.entries && typeof bookRaw.entries === 'object'
        ? Object.values(bookRaw.entries)
        : []
    : [];
  if (rawEntries.length > 0) {
    characterBook = {
      name: typeof bookRaw.name === 'string' ? bookRaw.name : undefined,
      entries: rawEntries.map((e: any) => ({
        keys: Array.isArray(e.keys) ? e.keys.map(String) : Array.isArray(e.key) ? e.key.map(String) : [],
        content: String(e.content || ''),
        comment: typeof e.comment === 'string' ? e.comment : typeof e.name === 'string' ? e.name : undefined,
        constant: Boolean(e.constant),
        enabled: e.enabled !== false && e.disable !== true,
      })),
    };
  }

  return {
    spec,
    name: String(data.name || raw.name || '未命名角色').trim(),
    description: String(data.description || raw.description || ''),
    personality: String(data.personality || raw.personality || ''),
    scenario: String(data.scenario || raw.scenario || ''),
    firstMes: String(data.first_mes || raw.first_mes || ''),
    alternateGreetings: Array.isArray(data.alternate_greetings) ? data.alternate_greetings.map(String) : [],
    characterBook,
    extensions,
    legacyFeatures: detectLegacyFeatures(rawJsonStr, extensions),
    raw,
  };
}
