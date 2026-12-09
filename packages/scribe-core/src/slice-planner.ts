/**
 * 纯单人叙忆并发切片规划器：
 * - 无变量非高压：1 片全跑
 * - 有变量非高压：2 片（记数 + 记录）
 * - 高压（出场已有卡 NPC >= 4 或 3 档 >= 2）：拆 记数(如有变量) + 记档 + 记人（>=6 人再拆 记人甲/记人乙）
 */

export interface ScribeSlice {
  name: string;
  allow: string[];
  deny: string[];
  instruction: string;
  /** 仅针对记人甲/乙：显式负责的角色名单 */
  targetNames?: string[];
}

const VARS_BLOCKS = ['变量', '数字核对'];
const LOG_BLOCKS = ['时间线', '场景', '日期表', '知情', '连锁', '待确认', '元指令', '性爱现场'];
const CHAR_BLOCKS = ['角色·', '新出场', '改名', '性爱·'];

export function inputHasMeta(userInput: string): boolean {
  return /[（(]/.test(String(userInput || ''));
}

export function parseStaleSlices(reason: string): string[] {
  const m = /｜缺:([^\s｜]+)/.exec(String(reason || ''));
  if (!m) return [];
  return m[1]!
    .split(/[,，、]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function planSoloScribeSlices(opts: {
  hasVars: boolean;
  tier: number;
  appearedNpcNames: string[];
  onlySliceNames?: string[];
}): ScribeSlice[] {
  const { hasVars, tier, appearedNpcNames } = opts;
  const npcCount = appearedNpcNames.length;
  const highPressure = npcCount >= 4 || (tier >= 3 && npcCount >= 2);

  let slices: ScribeSlice[];

  if (!highPressure && !hasVars) {
    slices = [
      {
        name: '全量',
        allow: [...LOG_BLOCKS, ...CHAR_BLOCKS],
        deny: [],
        instruction: '按规矩交本轮全部记录块（【时间线】【场景】及出场角色【角色·名】等）。',
      },
    ];
  } else if (!highPressure && hasVars) {
    slices = [
      {
        name: '记数',
        allow: VARS_BLOCKS,
        deny: [],
        instruction:
          '**这一份只管变量。** 只交【变量】（如有异常再交【数字核对】）。这一轮正文里发生的、变量规矩里要你改的，一样不漏；没变的不写。',
      },
      {
        name: '记录',
        allow: [...LOG_BLOCKS, ...CHAR_BLOCKS],
        deny: VARS_BLOCKS,
        instruction:
          '**这一份只管这一轮的记录和人物档案。** 交【时间线】【场景】等与【角色·名字】，【变量】归另一份，你一个字都不写。',
      },
    ];
  } else {
    slices = [];
    if (hasVars) {
      slices.push({
        name: '记数',
        allow: VARS_BLOCKS,
        deny: [],
        instruction: '**这一份只管变量。** 只交【变量】（要的话再交【数字核对】）。',
      });
    }
    slices.push({
      name: '记档',
      allow: LOG_BLOCKS,
      deny: [...VARS_BLOCKS, ...CHAR_BLOCKS],
      instruction:
        '**这一份只管这一轮的场景与事件记录。** 只交【时间线】【场景】【日期表】【知情】【连锁】【待确认】（有括号再交【元指令】，有亲密场景交【性爱现场】）。',
    });

    if (npcCount >= 6) {
      const mid = Math.ceil(npcCount / 2);
      const groupA = appearedNpcNames.slice(0, mid);
      const groupB = appearedNpcNames.slice(mid);
      slices.push({
        name: '记人甲',
        allow: groupA.map((n) => `角色·${n}`),
        deny: [],
        targetNames: groupA,
        instruction: `**这一份只管以下人物档案：${groupA.join('、')}。** 只交他们的【角色·名字】，别人与【新出场】【改名】一字不写。`,
      });
      slices.push({
        name: '记人乙',
        allow: CHAR_BLOCKS,
        deny: groupA.map((n) => `角色·${n}`),
        targetNames: groupB,
        instruction: `**这一份只管以下人物档案：${groupB.join('、')}，以及本轮新出场/改名人物。** ${groupA.join('、')} 归另一份，你一字不写。`,
      });
    } else {
      slices.push({
        name: '记人',
        allow: CHAR_BLOCKS,
        deny: [...VARS_BLOCKS, ...LOG_BLOCKS],
        targetNames: appearedNpcNames,
        instruction: '**这一份只管人物档案。** 只交【角色·名字】【新出场】【改名】【性爱·名字】。',
      });
    }
  }

  if (opts.onlySliceNames && opts.onlySliceNames.length > 0) {
    const want = new Set(opts.onlySliceNames);
    const filtered = slices.filter((s) => want.has(s.name));
    if (filtered.length > 0) return filtered;
  }
  return slices;
}
