#!/usr/bin/env node
/**
 * 叙忆 (Narramem) 一键安装脚本（默认启用可逆底层接管，安装后重启 SillyTavern 即可直接使用）
 * 用法：node scripts/install.mjs --st-dir "D:\path\to\SillyTavern" [--no-takeover]
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { enableTakeover } from '../server-plugin/dist/kernel/patcher.js';
import { ensureDir, exists, writeAtomic } from '../server-plugin/dist/kernel/storage-adapter.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function tryGit(cmd) {
  try {
    return execSync(cmd, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function parseArgs(argv) {
  let stDir = '';
  let takeover = true;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--st-dir' && argv[i + 1]) stDir = argv[++i];
    else if (argv[i] === '--no-takeover') takeover = false;
    else if (argv[i] === '--enable-takeover') takeover = true;
  }
  return { stDir, takeover };
}

async function ensureEnableServerPlugins(stDir) {
  const configPath = path.join(stDir, 'config.yaml');
  if (!(await exists(configPath))) {
    console.log('[narramem:install] 未发现 config.yaml（首次启动 ST 后会从 default/config.yaml 生成），请确保 enableServerPlugins: true。');
    return;
  }
  const raw = await fs.readFile(configPath, 'utf8');
  if (/^enableServerPlugins:\s*true\b/m.test(raw)) return;

  const backupPath = path.join(stDir, 'data', '_narramem', 'patch-backups', 'config.yaml.orig');
  if (!(await exists(backupPath))) {
    await writeAtomic(backupPath, Buffer.from(raw, 'utf8'));
  }

  let updated;
  if (/^enableServerPlugins:\s*false\b/m.test(raw)) {
    updated = raw.replace(/^enableServerPlugins:\s*false\b/m, 'enableServerPlugins: true');
  } else {
    updated = `${raw.trimEnd()}\nenableServerPlugins: true\n`;
  }
  await writeAtomic(configPath, updated);
  console.log('[narramem:install] 已在 config.yaml 中开启 enableServerPlugins: true（原文件已备份至 data/_narramem/patch-backups/config.yaml.orig）。');
}

async function copyDir(src, dst) {
  await ensureDir(dst);
  await fs.cp(src, dst, { recursive: true, force: true });
}

async function main() {
  const { stDir, takeover } = parseArgs(process.argv);
  if (!stDir) {
    console.error('用法：node scripts/install.mjs --st-dir <SillyTavern根目录> [--enable-takeover]');
    process.exit(2);
  }
  const resolvedSt = path.resolve(stDir);
  if (!(await exists(path.join(resolvedSt, 'src', 'server-main.js')))) {
    console.error(`错误：${resolvedSt} 不是有效的 SillyTavern 目录（缺少 src/server-main.js）`);
    process.exit(1);
  }

  // 1. 复制极薄前端启动扩展
  const launcherDst = path.join(resolvedSt, 'public', 'scripts', 'extensions', 'third-party', 'narramem-launcher');
  await copyDir(path.join(REPO_ROOT, 'st-launcher'), launcherDst);
  console.log(`[narramem:install] 已安装前端启动扩展 → ${launcherDst}`);

  // 2. 复制后端 Server Plugin（含 dist、web-dist 与自包含 @narramem/* 内部依赖包）
  const pluginDst = path.join(resolvedSt, 'plugins', 'narramem');
  await ensureDir(pluginDst);
  await copyDir(path.join(REPO_ROOT, 'server-plugin', 'dist'), path.join(pluginDst, 'dist'));

  // 写入干净的独立 package.json（剥离 pnpm workspace:* 声明，防止在 ST 内误触发安装报错）
  const rawPkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'server-plugin', 'package.json'), 'utf8'));
  const standalonePkg = {
    name: rawPkg.name,
    version: rawPkg.version,
    type: 'module',
    main: './dist/index.js',
  };
  await writeAtomic(path.join(pluginDst, 'package.json'), `${JSON.stringify(standalonePkg, null, 2)}\n`);

  // 将所有已编译的 @narramem/* 核心纯库复制到 plugins/narramem/node_modules/@narramem/ 实现 100% 自包含
  const workspacePkgs = ['shared', 'vars-core', 'world-core', 'prompt-core', 'scribe-core'];
  for (const pkgName of workspacePkgs) {
    const srcPkgDir = path.join(REPO_ROOT, 'packages', pkgName);
    const dstPkgDir = path.join(pluginDst, 'node_modules', '@narramem', pkgName);
    await ensureDir(dstPkgDir);
    await copyDir(path.join(srcPkgDir, 'dist'), path.join(dstPkgDir, 'dist'));
    const pkgMeta = JSON.parse(await fs.readFile(path.join(srcPkgDir, 'package.json'), 'utf8'));
    const cleanMeta = {
      name: pkgMeta.name,
      version: pkgMeta.version,
      type: 'module',
      main: pkgMeta.main || './dist/index.js',
      exports: pkgMeta.exports,
    };
    await writeAtomic(path.join(dstPkgDir, 'package.json'), `${JSON.stringify(cleanMeta, null, 2)}\n`);
  }

  const webDistSrc = path.join(REPO_ROOT, 'server-plugin', 'web-dist');
  if (await exists(webDistSrc)) {
    await copyDir(webDistSrc, path.join(pluginDst, 'web-dist'));
  }
  const assetsSrc = path.join(REPO_ROOT, 'server-plugin', 'assets');
  if (await exists(assetsSrc)) {
    await copyDir(assetsSrc, path.join(pluginDst, 'assets'));
  }
  const skillSrc = path.join(REPO_ROOT, 'skill');
  if (await exists(skillSrc)) {
    await copyDir(skillSrc, path.join(pluginDst, 'skill'));
  }
  await copyDir(path.join(REPO_ROOT, 'st-launcher'), path.join(pluginDst, 'st-launcher'));

  const commit = tryGit('git rev-parse HEAD') || 'local';
  const commitMsg = tryGit('git log -1 --pretty=%s') || 'source install';
  const versionMeta = {
    version: rawPkg.version,
    commit,
    commitShort: commit.slice(0, 7),
    message: commitMsg,
    builtAt: new Date().toISOString(),
    repo: 'sanmingyue/sanmingyue-narramem',
    branch: 'dist-plugin',
  };
  await writeAtomic(path.join(pluginDst, 'version.json'), `${JSON.stringify(versionMeta, null, 2)}\n`);
  console.log(`[narramem:install] 已安装自包含后端插件 → ${pluginDst}`);

  // 3. 确保 config.yaml 打开 enableServerPlugins
  await ensureEnableServerPlugins(resolvedSt);

  // 4. 默认启用单针底层接管（传 --no-takeover 可仅装平行插件）
  if (takeover) {
    const res = await enableTakeover(resolvedSt, path.join(resolvedSt, 'data'));
    console.log('[narramem:install] 已启用默认入口接管：', JSON.stringify(res, null, 2));
  }
  console.log('');
  console.log('================================================================');
  console.log('[narramem:install] 安装完成！请立即重启 SillyTavern 以启用叙忆。');
  console.log('  · 重启后打开酒馆即直接进入叙忆界面');
  console.log('  · 随时可点左下角「原版酒馆」或访问 /classic 切回原版');
  console.log('================================================================');
}

main().catch((err) => {
  console.error('[narramem:install] 失败：', err);
  process.exit(1);
});
