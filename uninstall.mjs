#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { disableAndRestoreTakeover, verifyTakeover } from './dist/kernel/patcher.js';
import { exists } from './dist/kernel/storage-adapter.js';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
let stDir = path.resolve(PLUGIN_DIR, '../..');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--st-dir' && process.argv[i + 1]) stDir = path.resolve(process.argv[++i]);
}

const restoreRes = await disableAndRestoreTakeover(stDir, path.join(stDir, 'data'));
const verify = await verifyTakeover(stDir, path.join(stDir, 'data'));
console.log('[narramem:uninstall] 核心文件还原结果：', JSON.stringify({ restoreRes, integrity: verify.integrity, sha256: verify.currentSha256 }, null, 2));

const launcherDir = path.join(stDir, 'public', 'scripts', 'extensions', 'third-party', 'narramem-launcher');
if (await exists(launcherDir)) {
  await fs.rm(launcherDir, { recursive: true, force: true });
  console.log(`[narramem:uninstall] 已清理前端启动扩展：${launcherDir}`);
}

const pluginDir = path.join(stDir, 'plugins', 'narramem');
if (await exists(pluginDir)) {
  await fs.rm(pluginDir, { recursive: true, force: true });
  console.log(`[narramem:uninstall] 已清理后端插件目录：${pluginDir}`);
}

console.log('[narramem:uninstall] 卸载完成！你的存档与角色卡（data/<user>/narramem/）已安全保留。请重启 SillyTavern。');
