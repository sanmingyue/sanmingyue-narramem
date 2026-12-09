import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentTarget, ChatMessage } from '../gateway/types.js';
import { runAgent } from '../gateway/run-agent.js';
import type { StUserDirectories } from '../kernel/paths.js';
import { exists, readTextSafe } from '../kernel/storage-adapter.js';
import { auditWorldCard, checkCardFile, type AuditIssue } from './card-auditor.js';
import { CardWriteSession, recordStudioUndoTurn, resolveCardWritablePath } from './card-writer-store.js';
import { parseStudioCommands } from './write-card-agent.js';

export type StudioStepKind =
  | 'outline'
  | 'character'
  | 'lore'
  | 'vars'
  | 'opening'
  | 'autofix'
  | 'convert_chars'
  | 'convert_vars'
  | 'convert_opening';

export interface StudioStepMeta {
  kind: StudioStepKind;
  flow: 'scratch' | 'convert' | 'both';
  title: string;
  desc: string;
  placeholder: string;
}

export const STUDIO_STEPS_META: StudioStepMeta[] = [
  {
    kind: 'outline',
    flow: 'scratch',
    title: '① 立项定纲（世界骨架）',
    desc: '1 次请求生成常驻世界总纲与卡片简介',
    placeholder: '例：雨夜江湖客栈，暗流涌动的悬疑武侠，克制留白文风…',
  },
  {
    kind: 'character',
    flow: 'scratch',
    title: '② 捏核心人物（可反复按次追加）',
    desc: '1 次请求生成符合叙忆生境标准的独立人物卡',
    placeholder: '例：客栈女掌柜沈青霜，表面温和算账，实为前朝暗卫，对陌生人戒心极重…',
  },
  {
    kind: 'lore',
    flow: 'scratch',
    title: '③ 扩充世界词条（可反复按次追加）',
    desc: '1 次请求生成带精准触发 tags 的势力/地点/规则词条',
    placeholder: '例：写一个关于「听雨楼情报网」与「暗桩暗号」的触发词条…',
  },
  {
    kind: 'vars',
    flow: 'scratch',
    title: '④ 设计变量与单尾状态栏',
    desc: '1 次请求生成变量.md，自动在最后一楼末尾渲染进度条/表格/花名册状态栏',
    placeholder: '例：需要银两、体力进度条、线索名单，以及人物好感与信任度的花名册…',
  },
  {
    kind: 'opening',
    flow: 'scratch',
    title: '⑤ 编写开场白（可写多条）',
    desc: '1 次请求生成带时空戳、强开局钩子且绝不抢玩家台词的开场白',
    placeholder: '例：暴雨夜，玩家浑身湿透推开客栈木门，大堂里只剩掌柜在拨算盘…',
  },
  {
    kind: 'convert_chars',
    flow: 'convert',
    title: '② 按次转述老卡人设',
    desc: '读 _原卡.json 与已拆设定，1 次请求转写为叙忆活态人物卡',
    placeholder: '可补充改写方向（留空则按原卡忠实转述为叙忆结构）…',
  },
  {
    kind: 'convert_vars',
    flow: 'convert',
    title: '③ 按次重铸老变量与单尾状态栏',
    desc: '读 _待转化/ 中的 MVU/EJS/HTML 状态栏，重铸为叙忆纯血 变量.md',
    placeholder: '可说明想保留哪些核心数值/好感/物品栏，彻底舍弃旧 MVU/脚本…',
  },
  {
    kind: 'convert_opening',
    flow: 'convert',
    title: '④ 按次重构开场白与触发词条',
    desc: '清理旧酒馆占位符与杂标签，生成干净时空栏开场白与关键词词条',
    placeholder: '可指定开场切入点或保留原开场白润色（留空默认清理并重构）…',
  },
  {
    kind: 'autofix',
    flow: 'both',
    title: '⑥ 体检与一键定向修错',
    desc: '基于 0 Token 体检报告，1 次请求精准修复硬错与死条目',
    placeholder: '留空自动修全部硬错与提醒，也可补充额外润色要求…',
  },
];

export interface FileProposal {
  path: string;
  existedBefore: boolean;
  oldContent: string;
  newContent: string;
  issues: AuditIssue[];
}

export interface RunStudioStepParams {
  userNarramemRoot: string;
  userDirs?: StUserDirectories;
  worldName: string;
  stepKind: StudioStepKind;
  prompt: string;
  confirmBeforeWrite?: boolean;
  targetOverride?: Omit<AgentTarget, 'agentId'>;
  signal?: AbortSignal;
}

export interface RunStudioStepResult {
  stepKind: StudioStepKind;
  reply: string;
  applied: boolean;
  proposals: FileProposal[];
  changedFiles: string[];
  turnId?: number;
  audit: Awaited<ReturnType<typeof auditWorldCard>>;
}

async function collectCompactContext(worldDir: string, stepKind: StudioStepKind): Promise<string> {
  const session = new CardWriteSession(worldDir);
  const files = await session.listFiles();
  const blocks: string[] = [];

  blocks.push(
    `【当前目录已有文件】\n${files.map((f) => `- ${f.path} (${f.size}B${f.isPending ? ' · 待转化' : ''})`).join('\n') || '（空目录）'}`,
  );

  // 总是附带总纲与简介（若有），保证世界观一致
  for (const f of files) {
    if (f.path === '_卡片信息.json' || f.path.includes('总纲') || f.path === '世界.md') {
      const txt = await readTextSafe(path.join(worldDir, f.path));
      blocks.push(`【参考：${f.path}】\n${txt.slice(0, 3500)}`);
    }
  }

  // 根据步骤只塞必要材料，极大节省 Token 且让中档模型不跑偏
  if (stepKind === 'opening' || stepKind === 'vars' || stepKind === 'character' || stepKind === 'lore') {
    const charFiles = files.filter((f) => (f.path.includes('人物') || f.path.includes('角色')) && f.path.endsWith('.md')).slice(0, 4);
    for (const f of charFiles) {
      const txt = await readTextSafe(path.join(worldDir, f.path));
      blocks.push(`【已有人物：${f.path}】\n${txt.slice(0, 2200)}`);
    }
    const varFile = files.find((f) => f.path === '变量.md');
    if (varFile && stepKind !== 'character') {
      const txt = await readTextSafe(path.join(worldDir, varFile.path));
      blocks.push(`【已有变量.md】\n${txt.slice(0, 2500)}`);
    }
  }

  if (stepKind === 'convert_chars' || stepKind === 'convert_opening') {
    const rawPath = path.join(worldDir, '_原卡.json');
    if (await exists(rawPath)) {
      const raw = await readTextSafe(rawPath);
      blocks.push(`【原卡 JSON 节选】\n${raw.slice(0, 7000)}`);
    }
    const existingOpen = files.find((f) => f.path.includes('开场白'));
    if (existingOpen && stepKind === 'convert_opening') {
      const txt = await readTextSafe(path.join(worldDir, existingOpen.path));
      blocks.push(`【原拆包开场白：${existingOpen.path}】\n${txt.slice(0, 3000)}`);
    }
  }

  if (stepKind === 'convert_vars') {
    const pendingFiles = files.filter((f) => f.isPending).slice(0, 6);
    for (const f of pendingFiles) {
      const txt = await readTextSafe(path.join(worldDir, f.path));
      blocks.push(`【老卡待转化原料：${f.path}】\n${txt.slice(0, 3200)}`);
    }
    const rawPath = path.join(worldDir, '_原卡.json');
    if (pendingFiles.length === 0 && (await exists(rawPath))) {
      const raw = await readTextSafe(rawPath);
      blocks.push(`【原卡 JSON 节选】\n${raw.slice(0, 5000)}`);
    }
  }

  if (stepKind === 'autofix') {
    const report = await auditWorldCard(worldDir, path.basename(worldDir));
    const issueLines = report.issues.map((x) => `- [${x.level}/${x.code}] ${x.file}: ${x.message}`);
    blocks.push(`【0 Token 体检问题清单】\n${issueLines.join('\n') || '暂无硬错，可按作者要求轻度润色。'}`);
    const touchedFiles = [...new Set(report.issues.map((x) => x.file).filter((f) => f && f !== '(整卡)'))].slice(0, 4);
    for (const rel of touchedFiles) {
      const abs = path.join(worldDir, rel);
      if (await exists(abs)) {
        blocks.push(`【待修文件：${rel}】\n${(await readTextSafe(abs)).slice(0, 4000)}`);
      }
    }
  }

  return blocks.join('\n\n');
}

function buildStepInstruction(stepKind: StudioStepKind): string {
  const common = `你是「叙忆（Narramem）」按次定向写卡专家。
【输出硬规则】
1. 只能用 \`《写卡:相对路径》\\n完整文件内容\\n《/写卡》\` 输出本次要新建或更新的文件（可输出 1~2 个文件，严禁省略号）；
2. 回复最末尾必须单独一行输出 \`《完》\`；
3. 严禁输出任何旧 MVU \`<UpdateVariable>\`、EJS \`<% %>\`、jQuery 或 \`window.TavernHelper\`；
4. 所有 .md 设定文件必须带标准 YAML Frontmatter（\`---\` 开头与结尾），常驻设定写 \`always: true\`，按需触发设定写 \`tags: [词1, 词2]\`，禁止两者都空导致死条目。`;

  switch (stepKind) {
    case 'outline':
      return `${common}\n【本步目标：立项定纲】\n1. 输出 \`《写卡:世界_总纲.md》\`（frontmatter: \`type: 世界\`, \`always: true\`），写清时代背景、核心矛盾、势力格局、叙事基调与写手注意事项（600~1200字，精炼高密度）；\n2. 可选同时输出 \`《写卡:_卡片信息.json》\` 更新简介与标签（合法 JSON，含 \`简介\`、\`标签\`、\`世界书: "程序挑"\`）。`;
    case 'character':
      return `${common}\n【本步目标：捏核心人物】\n输出 1 份 \`《写卡:角色_<姓名>.md》\`（frontmatter: \`type: 角色\`, \`tags: [姓名, 别名/称呼]\`）。结构包含：身份与外貌初稿、性格底色与矛盾点、说话口吻与习惯动作、对 \`{{user}}\` 的初始态度与隐藏秘密。绝不写成干瘪百科条目。`;
    case 'lore':
      return `${common}\n【本步目标：扩充世界词条】\n输出 1 份 \`《写卡:条目_<主题>.md》\`（frontmatter: \`type: 条目\`, \`tags: [3~6个精准触发关键词]\`），提供鲜活的地点/势力/规则细节与可触发剧情钩子。`;
    case 'vars':
      return `${common}\n【本步目标：设计变量与单尾状态栏】\n输出 \`《写卡:变量.md》\`（frontmatter: \`type: 变量\`、\`位置: 正文尾\`、\`手机: 收起\`）。\n严格遵循叙忆中文变量树声明语法（**初值必须写 \`默认 值\`，范围写 \`下限~上限\`**），例如：\n\`\`\`\n---\ntype: 变量\n位置: 正文尾\n手机: 收起\n---\n## 个人状态\n体力: 数字 0~100 默认 80 样式 条 颜色 绿\n银两: 数字 默认 50 单位 两 颜色 金\n随身物品: 名单 默认 旧玉佩,火折子\n\n## 花名册\n人物册: 册\n  好感: 数字 0~100 默认 30 样式 条 颜色 粉\n  状态: 文字 默认 初识\n\`\`\`\n保证初值合理、字段精炼，渲染到最后一楼末尾时清爽好看！`;
    case 'opening':
      return `${common}\n【本步目标：编写开场白】\n根据当前目录已有开场白编号（若无则写 \`开场白_01.md\`，已有则顺延编号），输出 \`《写卡:开场白_0X.md》\`（frontmatter: \`type: 开场白\`, \`title: 开场标题\`）。\n正文首行必须用反引号写出时空栏：\`地点 · YYYY年M月D日 · 星期X · HH:MM\`；正文 500~900 字，画面感强、给出清晰当下情境与可互动钩子，用 \`{{user}}\` 代指玩家，**绝不替玩家说话或做决定**。`;
    case 'convert_chars':
      return `${common}\n【本步目标：老卡人设转叙忆结构】\n把原卡中的核心角色设定清洗提炼为 1~2 份叙忆 \`角色_<姓名>.md\`（\`type: 角色\`, \`tags: [...]\`），去掉原卡里的系统指令、MVU 提示词和冗余套话，保留鲜活人设与关系张力。`;
    case 'convert_vars':
      return `${common}\n【本步目标：老卡变量/状态栏重铸为叙忆纯血单尾状态栏】\n把 \`_待转化/\` 里的旧 MVU / EJS / HTML 状态栏核心数值提取出来，重写成简洁优雅的叙忆 \`变量.md\`。\n严格遵守语法：frontmatter 里写 \`type: 变量\`、\`位置: 正文尾\`、\`手机: 收起\`；正文用 \`## 组名\` 分组，字段行写 \`名: 数字 0~100 默认 50 样式 条 颜色 粉\` 或 \`名: 文字 默认 正常\` 或 \`名: 开关 默认 关\` 或 \`名: 册\`（子字段缩进两格），严禁使用 \`- \` 列表前缀！`;
    case 'convert_opening':
      return `${common}\n【本步目标：重构老卡开场白】\n清理原卡开场白中的 \`<StatusPlaceHolderImpl/>\`、旧状态栏 HTML 块、MVU 标签等脏内容，输出干净的叙忆 \`开场白_01.md\`（\`type: 开场白\`，首行带时空栏反引号，保留原开场白氛围且不抢玩家台词）。`;
    case 'autofix':
      return `${common}\n【本步目标：体检定向修错】\n针对体检报告中的硬错与提醒，输出修复后的完整文件（\`《写卡:路径》...《/写卡》\`），确保修完后硬错归零。`;
  }
}

/**
 * 按次分步写卡执行器（1 次点击 = 1 次精准定向 LLM 请求）：
 * - 支持 `confirmBeforeWrite: true` 暂存为 Diff 提案，由作者预览后再落盘；
 * - 无论预览还是直写，均对每个文件跑单文件硬校验。
 */
export async function runStudioStep(params: RunStudioStepParams): Promise<RunStudioStepResult> {
  const worldDir = path.join(params.userNarramemRoot, 'worlds', params.worldName);
  const context = await collectCompactContext(worldDir, params.stepKind);
  const sysPrompt = buildStepInstruction(params.stepKind);

  const messages: ChatMessage[] = [
    { role: 'system', content: sysPrompt },
    {
      role: 'user',
      content: `${context}\n\n【作者本步要求】\n${params.prompt.trim() || '请按当前世界书内容高质量完成本步骤。'}`,
    },
  ];

  let rawOut = '';
  for await (const ev of runAgent({
    agentId: 'write_card',
    userDirs: params.userDirs,
    userDataRoot: params.userNarramemRoot,
    targetOverride: params.targetOverride,
    messages,
    toolRounds: 0,
    signal: params.signal,
  })) {
    if (ev.type === 'error') {
      throw new Error(ev.text || '按次写卡模型调用失败');
    }
    if (ev.type === 'result') rawOut = ev.body;
  }

  const parsed = parseStudioCommands(rawOut);
  const writeCmds = parsed.commands.filter((c) => c.kind === '写卡' && c.arg.trim());

  if (!parsed.complete && writeCmds.length > 0) {
    throw new Error('模型输出被截断（缺少《完》），为保护文件安全已拦截落盘，请缩短要求后重试本步。');
  }

  const proposals: FileProposal[] = [];
  for (const cmd of writeCmds) {
    const { abs, normRel } = resolveCardWritablePath(worldDir, cmd.arg);
    const existedBefore = await exists(abs);
    const oldContent = existedBefore ? await readTextSafe(abs) : '';
    const newContent = `${cmd.body.trimEnd()}\n`;
    const issues = await checkCardFile(worldDir, normRel, newContent);
    proposals.push({ path: normRel, existedBefore, oldContent, newContent, issues });
  }

  const changedFiles: string[] = [];
  let turnId: number | undefined;
  let applied = false;

  if (!params.confirmBeforeWrite && proposals.length > 0) {
    const res = await applyStudioProposals(
      params.userNarramemRoot,
      params.worldName,
      proposals.map((p) => ({ path: p.path, content: p.newContent })),
    );
    changedFiles.push(...res.changedFiles);
    turnId = res.turnId;
    applied = true;
  }

  const audit = await auditWorldCard(worldDir, params.worldName);
  return {
    stepKind: params.stepKind,
    reply: parsed.replyText || (proposals.length > 0 ? `已生成 ${proposals.length} 份文件草案` : rawOut.replace(/《完》\s*$/, '').trim()),
    applied,
    proposals,
    changedFiles,
    turnId,
    audit,
  };
}

/**
 * 原子确认落盘提案列表，并统一写入按轮撤回快照与 30 份版本归档。
 */
export async function applyStudioProposals(
  userNarramemRoot: string,
  worldName: string,
  items: Array<{ path: string; content: string }>,
): Promise<{ changedFiles: string[]; turnId: number; audit: Awaited<ReturnType<typeof auditWorldCard>> }> {
  const worldDir = path.join(userNarramemRoot, 'worlds', worldName);
  const session = new CardWriteSession(worldDir);
  const changedFiles: string[] = [];

  for (const item of items) {
    const saved = await session.writeFileGuarded(item.path, item.content, { skipReadLock: true });
    changedFiles.push(saved.path);
  }

  const turnId = await recordStudioUndoTurn(userNarramemRoot, worldName, session.turnChanges);
  const audit = await auditWorldCard(worldDir, worldName);
  return { changedFiles, turnId, audit };
}

/**
 * 0 Token 一键新建标准模板文件（像酒馆点击「+ 新条目」一样零 API 成本，直接进可视化表单填！）。
 */
export async function createTemplateFile(
  worldDir: string,
  templateType: 'world' | 'character' | 'lore' | 'vars' | 'opening',
  rawName?: string,
): Promise<{ path: string; content: string }> {
  const safeName = (rawName || '').trim().replace(/[\\/:*?"<>|]/g, '') || '新建条目';
  let relPath = '';
  let content = '';

  if (templateType === 'world') {
    relPath = safeName === '新建条目' ? '世界_总纲.md' : `世界_${safeName}.md`;
    content = `---\ntype: 世界\nalways: true\n---\n# ${safeName}\n\n在这里填写常驻世界观背景、核心规则与叙事氛围。\n`;
  } else if (templateType === 'character') {
    relPath = `角色_${safeName}.md`;
    content = `---\ntype: 角色\ntags:\n  - ${safeName}\n---\n# ${safeName}\n\n- 身份：\n- 外观：\n- 性格与底色：\n- 说话口吻：\n- 与 {{user}} 的关系：\n`;
  } else if (templateType === 'lore') {
    relPath = `条目_${safeName}.md`;
    content = `---\ntype: 条目\ntags:\n  - ${safeName}\n---\n# ${safeName}\n\n命中上方触发词时注入本条设定。\n`;
  } else if (templateType === 'vars') {
    relPath = '变量.md';
    content = `---\ntype: 变量\n位置: 正文尾\n手机: 收起\n---\n## 个人状态\n体力: 数字 0~100 默认 80 样式 条 颜色 绿\n银两: 数字 默认 50 单位 两 颜色 金\n随身物品: 名单 默认 旧玉佩,火折子\n\n## 人物关系\n花名册: 册\n  好感: 数字 0~100 默认 30 样式 条 颜色 粉\n  态度: 文字 默认 初识\n`;
  } else {
    // 顺延开场白编号
    let idx = 1;
    while (await exists(path.join(worldDir, `开场白_${String(idx).padStart(2, '0')}.md`))) {
      idx++;
    }
    relPath = `开场白_${String(idx).padStart(2, '0')}.md`;
    content = `---\ntype: 开场白\ntitle: ${safeName === '新建条目' ? `开场白 ${idx}` : safeName}\n---\n\`地点 · 1年1月1日 · 星期一 · 20:00\`\n\n夜色沉沉，{{user}}站在门前，正准备推开那扇木门……\n`;
  }

  const session = new CardWriteSession(worldDir);
  const saved = await session.writeFileGuarded(relPath, content, { skipReadLock: true });
  return { path: saved.path, content };
}

/**
 * 列出指定文件在 `_写卡历史/` 中归档的历史版本（最多 30 份，最新在前）。
 */
export async function listFileVersions(worldDir: string, relPath: string): Promise<Array<{ id: string; size: number }>> {
  const { normRel } = resolveCardWritablePath(worldDir, relPath);
  const safeKey = normRel.replace(/[\\/]/g, '__');
  const histDir = path.join(worldDir, '_写卡历史', safeKey);
  if (!(await exists(histDir))) return [];
  const names = (await fs.readdir(histDir)).filter((x) => !x.startsWith('.')).sort().reverse();
  const out: Array<{ id: string; size: number }> = [];
  for (const name of names) {
    const st = await fs.stat(path.join(histDir, name));
    out.push({ id: name, size: st.size });
  }
  return out;
}

export async function restoreFileVersion(
  userNarramemRoot: string,
  worldName: string,
  relPath: string,
  versionId: string,
): Promise<{ path: string; content: string }> {
  const worldDir = path.join(userNarramemRoot, 'worlds', worldName);
  const { normRel } = resolveCardWritablePath(worldDir, relPath);
  const safeKey = normRel.replace(/[\\/]/g, '__');
  const safeVer = path.basename(versionId);
  const verPath = path.join(worldDir, '_写卡历史', safeKey, safeVer);
  if (!(await exists(verPath))) {
    throw new Error(`历史版本不存在：${safeVer}`);
  }
  const content = await readTextSafe(verPath);
  const session = new CardWriteSession(worldDir);
  await session.writeFileGuarded(normRel, content, { skipReadLock: true });
  await recordStudioUndoTurn(userNarramemRoot, worldName, session.turnChanges);
  return { path: normRel, content };
}
