#!/usr/bin/env node
/**
 * 叙忆 (Narramem) 预编译成品一键安装脚本（零编译依赖，支持 Windows / macOS / Linux / Android Termux）
 * 用法：node plugins/narramem/install.mjs [--st-dir <SillyTavern根目录>] [--no-takeover]
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { enableTakeover } from './dist/kernel/patcher.js';
import { ensureDir, exists, writeAtomic } from './dist/kernel/storage-adapter.js';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  let stDir = '';
  let takeover = true;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--st-dir' && argv[i + 1]) stDir = argv[++i];
    else if (argv[i] === '--no-takeover') takeover = false;
    else if (argv[i] === '--enable-takeover') takeover = true;
  }
  if (!stDir) {
    // 默认自动识别父级的父级目录（即 <SillyTavern>/plugins/narramem -> <SillyTavern>）
    stDir = path.resolve(PLUGIN_DIR, '../..');
  }
  return { stDir: path.resolve(stDir), takeover };
}

async function ensureEnableServerPlugins(stDir) {
  const configPath = path.join(stDir, 'config.yaml');
  if (!(await exists(configPath))) {
    console.log('[narramem:install] 未发现 config.yaml，请确认首次启动 ST 后开启 enableServerPlugins: true。');
    return;
  }
  const raw = await fs.readFile(configPath, 'utf8');
  if (/^enableServerPlugins:\s*true\b/m.test(raw)) return;

  const backupPath = path.join(stDir, 'data', '_narramem', 'patch-backups', 'config.yaml.orig');
  if (!(await exists(backupPath))) {
    await writeAtomic(backupPath, Buffer.from(raw, 'utf8'));
  }

  const updated = /^enableServerPlugins:\s*false\b/m.test(raw)
    ? raw.replace(/^enableServerPlugins:\s*false\b/m, 'enableServerPlugins: true')
    : `${raw.trimEnd()}\nenableServerPlugins: true\n`;
  await writeAtomic(configPath, updated);
  console.log('[narramem:install] 已在 config.yaml 中开启 enableServerPlugins: true（原件已备份）。');
}

async function main() {
  const { stDir, takeover } = parseArgs(process.argv);
  if (!(await exists(path.join(stDir, 'src', 'server-main.js')))) {
    console.error(`错误：${stDir} 不是有效的 SillyTavern 目录（缺少 src/server-main.js）。请用 --st-dir 指定酒馆根目录。`);
    process.exit(1);
  }

  const expectedPluginDir = path.join(stDir, 'plugins', 'narramem');
  if (path.resolve(PLUGIN_DIR) !== path.resolve(expectedPluginDir)) {
    await ensureDir(expectedPluginDir);
    await fs.cp(PLUGIN_DIR, expectedPluginDir, { recursive: true, force: true });
    console.log(`[narramem:install] 已复制预编译插件 → ${expectedPluginDir}`);
  }

  const launcherSrc = path.join(PLUGIN_DIR, 'st-launcher');
  const launcherDst = path.join(stDir, 'public', 'scripts', 'extensions', 'third-party', 'narramem-launcher');
  if (await exists(launcherSrc)) {
    await ensureDir(launcherDst);
    await fs.cp(launcherSrc, launcherDst, { recursive: true, force: true });
    console.log(`[narramem:install] 已同步前端启动扩展 → ${launcherDst}`);
  }

  await ensureEnableServerPlugins(stDir);

  if (takeover) {
    const res = await enableTakeover(stDir, path.join(stDir, 'data'));
    console.log('[narramem:install] 已启用默认入口接管：', JSON.stringify(res, null, 2));
  }

  console.log('');
  console.log('================================================================');
  console.log('[narramem:install] 安装完成！请立即重启 SillyTavern 以启用叙忆。');
  console.log('  · 重启后打开酒馆即直接进入叙忆界面');
  console.log('  · 随时可点左下角「原版酒馆」或访问 /classic 切回原版');
  console.log('  · 后续有新版本可在叙忆「设置 → 版本与更新」一键在线更新');
  console.log('================================================================');
}

main().catch((err) => {
  console.error('[narramem:install] 失败：', err);
  process.exit(1);
});
