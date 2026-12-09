#!/usr/bin/env node
/**
 * 叙忆 (Narramem) 离线/常规一键还原脚本
 * 用法：node scripts/restore.mjs --st-dir "D:\path\to\SillyTavern"
 * 即使 SillyTavern 因极端情况无法启动，运行本脚本也能 100% 字节级还原原版核心文件。
 */
import path from 'node:path';
import process from 'node:process';
import { disableAndRestoreTakeover, verifyTakeover } from '../server-plugin/dist/kernel/patcher.js';

function parseArgs(argv) {
  let stDir = '';
  let dataRoot = '';
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--st-dir' && argv[i + 1]) stDir = argv[++i];
    else if (argv[i] === '--data-root' && argv[i + 1]) dataRoot = argv[++i];
  }
  return { stDir, dataRoot };
}

async function main() {
  const { stDir, dataRoot } = parseArgs(process.argv);
  if (!stDir) {
    console.error('用法：node scripts/restore.mjs --st-dir <SillyTavern根目录> [--data-root <data目录>]');
    process.exit(2);
  }
  const resolvedSt = path.resolve(stDir);
  const resolvedData = dataRoot ? path.resolve(dataRoot) : path.join(resolvedSt, 'data');

  const res = await disableAndRestoreTakeover(resolvedSt, resolvedData);
  const check = await verifyTakeover(resolvedSt, resolvedData);
  console.log(JSON.stringify({ restore: res, verify: check }, null, 2));
}

main().catch((err) => {
  console.error('[narramem:restore] 失败：', err);
  process.exit(1);
});
