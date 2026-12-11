#!/usr/bin/env node
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { disableAndRestoreTakeover, verifyTakeover } from './dist/kernel/patcher.js';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
let stDir = path.resolve(PLUGIN_DIR, '../..');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--st-dir' && process.argv[i + 1]) stDir = path.resolve(process.argv[++i]);
}

const res = await disableAndRestoreTakeover(stDir, path.join(stDir, 'data'));
const v = await verifyTakeover(stDir, path.join(stDir, 'data'));
console.log('[narramem:restore] 已关闭接管并还原原版入口：', JSON.stringify({ res, integrity: v.integrity, sha256: v.currentSha256 }, null, 2));
console.log('[narramem:restore] 请重启 SillyTavern 生效。');
