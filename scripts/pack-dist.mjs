#!/usr/bin/env node
/**
 * 叙忆 (Narramem) 预编译成品打包脚本（供 GitHub Actions 自动发布 `dist-plugin` 分支及本地测试使用）。
 * 用法：node scripts/pack-dist.mjs --out <输出目录>
 *
 * 产出目录 100% 自包含（零 pnpm / 零编译依赖），玩家只需把 `dist-plugin` 分支克隆到
 * `<SillyTavern>/plugins/narramem` 并执行 `node plugins/narramem/install.mjs` 即可安装完成，
 * 后续可通过 SillyTavern 自动更新或叙忆设置页「一键更新」原地升级。
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseOutDir(argv) {
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) return path.resolve(argv[++i]);
  }
  return path.join(REPO_ROOT, '.dist-plugin-stage');
}

function tryGit(cmd) {
  try {
    return execSync(cmd, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

async function copyDir(src, dst) {
  await fs.mkdir(dst, { recursive: true });
  await fs.cp(src, dst, { recursive: true, force: true });
}

const STANDALONE_INSTALL_MJS = `#!/usr/bin/env node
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
  if (/^enableServerPlugins:\\s*true\\b/m.test(raw)) return;

  const backupPath = path.join(stDir, 'data', '_narramem', 'patch-backups', 'config.yaml.orig');
  if (!(await exists(backupPath))) {
    await writeAtomic(backupPath, Buffer.from(raw, 'utf8'));
  }

  const updated = /^enableServerPlugins:\\s*false\\b/m.test(raw)
    ? raw.replace(/^enableServerPlugins:\\s*false\\b/m, 'enableServerPlugins: true')
    : \`\${raw.trimEnd()}\\nenableServerPlugins: true\\n\`;
  await writeAtomic(configPath, updated);
  console.log('[narramem:install] 已在 config.yaml 中开启 enableServerPlugins: true（原件已备份）。');
}

async function main() {
  const { stDir, takeover } = parseArgs(process.argv);
  if (!(await exists(path.join(stDir, 'src', 'server-main.js')))) {
    console.error(\`错误：\${stDir} 不是有效的 SillyTavern 目录（缺少 src/server-main.js）。请用 --st-dir 指定酒馆根目录。\`);
    process.exit(1);
  }

  const expectedPluginDir = path.join(stDir, 'plugins', 'narramem');
  if (path.resolve(PLUGIN_DIR) !== path.resolve(expectedPluginDir)) {
    await ensureDir(expectedPluginDir);
    await fs.cp(PLUGIN_DIR, expectedPluginDir, { recursive: true, force: true });
    console.log(\`[narramem:install] 已复制预编译插件 → \${expectedPluginDir}\`);
  }

  const launcherSrc = path.join(PLUGIN_DIR, 'st-launcher');
  const launcherDst = path.join(stDir, 'public', 'scripts', 'extensions', 'third-party', 'narramem-launcher');
  if (await exists(launcherSrc)) {
    await ensureDir(launcherDst);
    await fs.cp(launcherSrc, launcherDst, { recursive: true, force: true });
    console.log(\`[narramem:install] 已同步前端启动扩展 → \${launcherDst}\`);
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
`;

const STANDALONE_RESTORE_MJS = `#!/usr/bin/env node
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
`;

const STANDALONE_UNINSTALL_MJS = `#!/usr/bin/env node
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
  console.log(\`[narramem:uninstall] 已清理前端启动扩展：\${launcherDir}\`);
}

const pluginDir = path.join(stDir, 'plugins', 'narramem');
if (await exists(pluginDir)) {
  await fs.rm(pluginDir, { recursive: true, force: true });
  console.log(\`[narramem:uninstall] 已清理后端插件目录：\${pluginDir}\`);
}

console.log('[narramem:uninstall] 卸载完成！你的存档与角色卡（data/<user>/narramem/）已安全保留。请重启 SillyTavern。');
`;

async function main() {
  const outDir = parseOutDir(process.argv);
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  // 1. 复制 dist / web-dist / assets / skill / st-launcher
  await copyDir(path.join(REPO_ROOT, 'server-plugin', 'dist'), path.join(outDir, 'dist'));
  await copyDir(path.join(REPO_ROOT, 'server-plugin', 'web-dist'), path.join(outDir, 'web-dist'));
  await copyDir(path.join(REPO_ROOT, 'server-plugin', 'assets'), path.join(outDir, 'assets'));
  await copyDir(path.join(REPO_ROOT, 'skill'), path.join(outDir, 'skill'));
  await copyDir(path.join(REPO_ROOT, 'st-launcher'), path.join(outDir, 'st-launcher'));

  // 2. 复制自包含内部 @narramem/* 包
  for (const pkgName of ['shared', 'vars-core', 'world-core', 'prompt-core', 'scribe-core']) {
    const srcPkg = path.join(REPO_ROOT, 'packages', pkgName);
    const dstPkg = path.join(outDir, 'node_modules', '@narramem', pkgName);
    await copyDir(path.join(srcPkg, 'dist'), path.join(dstPkg, 'dist'));
    const rawMeta = JSON.parse(await fs.readFile(path.join(srcPkg, 'package.json'), 'utf8'));
    const cleanMeta = {
      name: rawMeta.name,
      version: rawMeta.version,
      type: 'module',
      main: rawMeta.main || './dist/index.js',
      exports: rawMeta.exports,
    };
    await fs.writeFile(path.join(dstPkg, 'package.json'), `${JSON.stringify(cleanMeta, null, 2)}\n`, 'utf8');
  }

  // 3. 写入干净 package.json + version.json + LICENSE / NOTICE
  const rawServerPkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'server-plugin', 'package.json'), 'utf8'));
  const standalonePkg = {
    name: rawServerPkg.name,
    version: rawServerPkg.version,
    type: 'module',
    main: './dist/index.js',
  };
  await fs.writeFile(path.join(outDir, 'package.json'), `${JSON.stringify(standalonePkg, null, 2)}\n`, 'utf8');

  const commit = process.env.GITHUB_SHA || tryGit('git rev-parse HEAD') || 'local';
  const message = tryGit('git log -1 --pretty=%s') || 'Narramem prebuilt release';
  const versionInfo = {
    version: rawServerPkg.version,
    commit,
    commitShort: commit.slice(0, 7),
    message,
    builtAt: new Date().toISOString(),
    repo: 'sanmingyue/sanmingyue-narramem',
    branch: 'dist-plugin',
  };
  await fs.writeFile(path.join(outDir, 'version.json'), `${JSON.stringify(versionInfo, null, 2)}\n`, 'utf8');

  for (const doc of ['LICENSE', 'NOTICE']) {
    await fs.copyFile(path.join(REPO_ROOT, doc), path.join(outDir, doc));
  }

  // 4. 写入自包含安装/还原/卸载脚本与分支说明
  await fs.writeFile(path.join(outDir, 'install.mjs'), STANDALONE_INSTALL_MJS, 'utf8');
  await fs.writeFile(path.join(outDir, 'restore.mjs'), STANDALONE_RESTORE_MJS, 'utf8');
  await fs.writeFile(path.join(outDir, 'uninstall.mjs'), STANDALONE_UNINSTALL_MJS, 'utf8');
  await fs.writeFile(
    path.join(outDir, 'README.md'),
    `# 叙忆 · Narramem（预编译成品分支 \`dist-plugin\`）\n\n本分支由 GitHub Actions 从 \`main\` 自动构建发布，供玩家免编译直接安装与一键更新。\n源码与完整文档请访问：[sanmingyue/sanmingyue-narramem](https://github.com/sanmingyue/sanmingyue-narramem)。\n`,
    'utf8',
  );

  console.log(`[narramem:pack-dist] 预编译成品打包完成 → ${outDir} (commit=${versionInfo.commitShort})`);
}

main().catch((err) => {
  console.error('[narramem:pack-dist] 失败：', err);
  process.exit(1);
});
