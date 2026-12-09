#!/usr/bin/env node
/**
 * 叙忆 (Narramem) 一键安全卸载脚本
 * 用法：node scripts/uninstall.mjs --st-dir "D:\path\to\SillyTavern" [--restore-config]
 * 1. 先执行 SHA-256 校验的 100% 字节级还原 src/server-main.js；
 * 2. 移除 plugins/narramem 与 public/scripts/extensions/third-party/narramem-launcher；
 * 3. 可选恢复 config.yaml.orig 备份；
 * 4. 默认严禁删除 data/<handle>/narramem/ 中的用户世界书与存档数据。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { disableAndRestoreTakeover, verifyTakeover } from '../server-plugin/dist/kernel/patcher.js';
import { exists, writeAtomic } from '../server-plugin/dist/kernel/storage-adapter.js';

function parseArgs(argv) {
  let stDir = '';
  let dataRoot = '';
  let restoreConfig = false;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--st-dir' && argv[i + 1]) stDir = argv[++i];
    else if (argv[i] === '--data-root' && argv[i + 1]) dataRoot = argv[++i];
    else if (argv[i] === '--restore-config') restoreConfig = true;
  }
  return { stDir, dataRoot, restoreConfig };
}

async function main() {
  const { stDir, dataRoot, restoreConfig } = parseArgs(process.argv);
  if (!stDir) {
    console.error('用法：node scripts/uninstall.mjs --st-dir <SillyTavern根目录> [--restore-config]');
    process.exit(2);
  }

  const resolvedSt = path.resolve(stDir);
  const resolvedData = dataRoot ? path.resolve(dataRoot) : path.join(resolvedSt, 'data');

  // 1. 先还原单针补丁
  const restoreRes = await disableAndRestoreTakeover(resolvedSt, resolvedData);
  const verifyRes = await verifyTakeover(resolvedSt, resolvedData);
  console.log('[narramem:uninstall] 核心文件还原结果：', JSON.stringify({ restoreRes, integrity: verifyRes.integrity, sha256: verifyRes.currentSha256 }, null, 2));

  // 2. 删除后端插件与前端启动器
  const pluginDir = path.join(resolvedSt, 'plugins', 'narramem');
  const launcherDir = path.join(resolvedSt, 'public', 'scripts', 'extensions', 'third-party', 'narramem-launcher');
  await fs.rm(pluginDir, { recursive: true, force: true });
  await fs.rm(launcherDir, { recursive: true, force: true });
  console.log(`[narramem:uninstall] 已清理插件目录：${pluginDir}`);
  console.log(`[narramem:uninstall] 已清理前端启动扩展：${launcherDir}`);

  // 3. 可选恢复 config.yaml
  if (restoreConfig) {
    const cfgBackup = path.join(resolvedData, '_narramem', 'patch-backups', 'config.yaml.orig');
    if (await exists(cfgBackup)) {
      const raw = await fs.readFile(cfgBackup);
      await writeAtomic(path.join(resolvedSt, 'config.yaml'), raw);
      console.log('[narramem:uninstall] 已恢复 config.yaml 原始备份。');
    }
  }

  console.log('[narramem:uninstall] 卸载完成！你的世界书与存档数据（data/<user>/narramem/）已安全保留。请重启 SillyTavern。');
}

main().catch((err) => {
  console.error('[narramem:uninstall] 失败：', err);
  process.exit(1);
});
