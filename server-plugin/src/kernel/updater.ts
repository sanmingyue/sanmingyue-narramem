/**
 * 叙忆（Narramem）内置在线版本检查与原地一键更新器
 * - 通过 raw.githubusercontent.com 读取 `dist-plugin` 成品分支的 `version.json`（无 GitHub API 频率上限）；
 * - 精准对比源仓库 commit，兼容「dist-plugin 克隆安装」「压缩包安装」「源码安装」三种来源；
 * - 一键原地更新仅覆盖插件代码与前端静态文件，绝不触碰 `src/server-main.js` 与 `data/<user>/narramem/` 用户存档数据！
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PLUGIN_VERSION } from '@narramem/shared';
import { ensureDir, exists, readJsonSafe } from './storage-adapter.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_REPO = 'sanmingyue/sanmingyue-narramem';
export const DEFAULT_DIST_BRANCH = 'dist-plugin';
const CACHE_TTL_MS = 10 * 60 * 1000;

export interface InstalledVersionMeta {
  version: string;
  commit: string;
  commitShort: string;
  message: string;
  builtAt: string;
  repo: string;
  branch: string;
}

export interface UpdateCheckResult {
  ok: boolean;
  repo: string;
  branch: string;
  currentVersion: string;
  currentCommit: string;
  currentCommitShort: string;
  currentBuiltAt: string;
  latestVersion: string;
  latestCommit: string;
  latestCommitShort: string;
  latestMessage: string;
  latestBuiltAt: string;
  hasUpdate: boolean;
  updateMethod: 'git' | 'archive';
  checkedAt: string;
  error?: string;
}

export interface UpdateApplyResult {
  ok: boolean;
  method: 'git' | 'archive';
  previousCommitShort: string;
  newCommitShort: string;
  latestMessage: string;
  launcherSynced: boolean;
  needsRestart: boolean;
  message: string;
}

let cachedCheck: { at: number; result: UpdateCheckResult } | null = null;

export function resetUpdateCache(): void {
  cachedCheck = null;
}

export async function readInstalledVersion(pluginRoot: string): Promise<InstalledVersionMeta> {
  const versionPath = path.join(pluginRoot, 'version.json');
  const raw = await readJsonSafe<Partial<InstalledVersionMeta>>(versionPath, {});
  const pkg = await readJsonSafe<{ version?: string }>(path.join(pluginRoot, 'package.json'), {});
  const commit = String(raw.commit || '').trim();
  return {
    version: String(raw.version || pkg.version || PLUGIN_VERSION),
    commit,
    commitShort: String(raw.commitShort || commit.slice(0, 7) || 'local'),
    message: String(raw.message || ''),
    builtAt: String(raw.builtAt || ''),
    repo: String(raw.repo || DEFAULT_REPO),
    branch: String(raw.branch || DEFAULT_DIST_BRANCH),
  };
}

export interface FetchRemoteVersionOpts {
  repo?: string;
  branch?: string;
  fetchImpl?: typeof fetch;
}

/**
 * 读取远端 `dist-plugin` 分支的 `version.json`（优先 raw.githubusercontent.com，零 API 限流；失败回退 GitHub API）。
 */
export async function fetchRemoteDistVersion(opts: FetchRemoteVersionOpts = {}): Promise<InstalledVersionMeta> {
  const repo = opts.repo || DEFAULT_REPO;
  const branch = opts.branch || DEFAULT_DIST_BRANCH;
  const doFetch = opts.fetchImpl || fetch;

  const rawUrl = `https://raw.githubusercontent.com/${repo}/${branch}/version.json?t=${Date.now()}`;
  const res = await doFetch(rawUrl, {
    headers: { 'User-Agent': 'Narramem-Updater/0.1' },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok) {
    const data = (await res.json()) as Partial<InstalledVersionMeta>;
    const commit = String(data.commit || '').trim();
    if (commit) {
      return {
        version: String(data.version || PLUGIN_VERSION),
        commit,
        commitShort: String(data.commitShort || commit.slice(0, 7)),
        message: String(data.message || ''),
        builtAt: String(data.builtAt || ''),
        repo,
        branch,
      };
    }
  }

  // 回退 GitHub API commits 接口
  const apiUrl = `https://api.github.com/repos/${repo}/commits/${branch}`;
  const apiRes = await doFetch(apiUrl, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Narramem-Updater/0.1' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!apiRes.ok) {
    throw new Error(`无法连接 GitHub 检查更新（HTTP ${apiRes.status}）`);
  }
  const j = (await apiRes.json()) as any;
  const sha = String(j?.sha || '').trim();
  const msg = String(j?.commit?.message || '').split(/\r?\n/)[0] || '';
  const date = String(j?.commit?.committer?.date || '');
  return {
    version: PLUGIN_VERSION,
    commit: sha,
    commitShort: sha.slice(0, 7),
    message: msg,
    builtAt: date,
    repo,
    branch,
  };
}

export async function checkForUpdates(
  pluginRoot: string,
  opts: { force?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<UpdateCheckResult> {
  const now = Date.now();
  if (!opts.force && cachedCheck && now - cachedCheck.at < CACHE_TTL_MS) {
    return cachedCheck.result;
  }

  const local = await readInstalledVersion(pluginRoot);
  const hasGit = await exists(path.join(pluginRoot, '.git'));
  const updateMethod: 'git' | 'archive' = hasGit ? 'git' : 'archive';
  const checkedAt = new Date().toISOString();

  try {
    const remote = await fetchRemoteDistVersion({
      repo: local.repo,
      branch: local.branch,
      fetchImpl: opts.fetchImpl,
    });
    const sameCommit =
      Boolean(local.commit && remote.commit) &&
      (local.commit === remote.commit ||
        local.commitShort === remote.commitShort ||
        remote.commit.startsWith(local.commit) ||
        local.commit.startsWith(remote.commit));
    const hasUpdate = Boolean(remote.commit) && !sameCommit;

    const result: UpdateCheckResult = {
      ok: true,
      repo: local.repo,
      branch: local.branch,
      currentVersion: local.version,
      currentCommit: local.commit,
      currentCommitShort: local.commitShort,
      currentBuiltAt: local.builtAt,
      latestVersion: remote.version,
      latestCommit: remote.commit,
      latestCommitShort: remote.commitShort,
      latestMessage: remote.message,
      latestBuiltAt: remote.builtAt,
      hasUpdate,
      updateMethod,
      checkedAt,
    };
    cachedCheck = { at: now, result };
    return result;
  } catch (err: any) {
    return {
      ok: false,
      repo: local.repo,
      branch: local.branch,
      currentVersion: local.version,
      currentCommit: local.commit,
      currentCommitShort: local.commitShort,
      currentBuiltAt: local.builtAt,
      latestVersion: '',
      latestCommit: '',
      latestCommitShort: '',
      latestMessage: '',
      latestBuiltAt: '',
      hasUpdate: false,
      updateMethod,
      checkedAt,
      error: err?.message || String(err),
    };
  }
}

const SYNC_PLUGIN_ITEMS = [
  'dist',
  'web-dist',
  'assets',
  'skill',
  'st-launcher',
  'node_modules',
  'package.json',
  'version.json',
  'install.mjs',
  'restore.mjs',
  'uninstall.mjs',
  'LICENSE',
  'NOTICE',
];

async function syncLauncherToSt(pluginRoot: string, stRoot: string): Promise<boolean> {
  const launcherSrc = path.join(pluginRoot, 'st-launcher');
  const stPublicExt = path.join(stRoot, 'public', 'scripts', 'extensions', 'third-party');
  if (!(await exists(launcherSrc)) || !(await exists(path.join(stRoot, 'src', 'server-main.js')))) {
    return false;
  }
  const dst = path.join(stPublicExt, 'narramem-launcher');
  await ensureDir(dst);
  await fs.cp(launcherSrc, dst, { recursive: true, force: true });
  return true;
}

/**
 * 从解压好的预编译成品目录安全覆写插件核心内容（绝不触碰用户存档与 `server-main.js`）。
 */
export async function applyExtractedBundle(extractedRoot: string, pluginRoot: string): Promise<void> {
  if (!(await exists(path.join(extractedRoot, 'dist', 'index.js')))) {
    throw new Error('下载的更新包不完整（缺少 dist/index.js），已中止更新以保护现有安装');
  }
  for (const item of SYNC_PLUGIN_ITEMS) {
    const src = path.join(extractedRoot, item);
    if (!(await exists(src))) continue;
    const dst = path.join(pluginRoot, item);
    const stat = await fs.stat(src);
    if (stat.isDirectory()) {
      await ensureDir(dst);
      await fs.cp(src, dst, { recursive: true, force: true });
    } else {
      await fs.copyFile(src, dst);
    }
  }
}

/**
 * 一键原地更新叙忆：
 * - 若 `plugins/narramem` 是 `dist-plugin` git 仓库，走 `git fetch + reset --hard`；
 * - 否则自动下载 `dist-plugin` tar.gz 预编译成品包解压覆写；
 * - 同步刷新 `narramem-launcher` 前端启动扩展，全程不动 `server-main.js` 与 `data/` 用户存档。
 */
export async function applyPluginUpdate(
  pluginRoot: string,
  stRoot: string,
  opts: { fetchImpl?: typeof fetch; archiveUrlOverride?: string } = {},
): Promise<UpdateApplyResult> {
  const before = await readInstalledVersion(pluginRoot);
  const hasGit = await exists(path.join(pluginRoot, '.git'));
  let method: 'git' | 'archive' = hasGit ? 'git' : 'archive';

  if (hasGit && !opts.archiveUrlOverride) {
    try {
      await execFileAsync('git', ['fetch', 'origin', before.branch, '--depth', '1'], {
        cwd: pluginRoot,
        timeout: 45_000,
      });
      await execFileAsync('git', ['reset', '--hard', `origin/${before.branch}`], {
        cwd: pluginRoot,
        timeout: 20_000,
      });
    } catch {
      // 若 git 因代理或本地状态失败，自动无缝回退到直连压缩包更新！
      method = 'archive';
    }
  }

  if (method === 'archive') {
    const doFetch = opts.fetchImpl || fetch;
    const url =
      opts.archiveUrlOverride ||
      `https://codeload.github.com/${before.repo}/tar.gz/refs/heads/${before.branch}`;
    const res = await doFetch(url, {
      headers: { 'User-Agent': 'Narramem-Updater/0.1' },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      throw new Error(`下载预编译更新包失败（HTTP ${res.status}）`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'narramem-update-'));
    try {
      const tarPath = path.join(tmpDir, 'bundle.tar.gz');
      const extractDir = path.join(tmpDir, 'out');
      await fs.writeFile(tarPath, buf);
      await ensureDir(extractDir);
      await execFileAsync('tar', ['-xzf', tarPath, '-C', extractDir], { timeout: 30_000 });

      const entries = await fs.readdir(extractDir, { withFileTypes: true });
      const topDir = entries.find((e) => e.isDirectory());
      const extractedRoot = topDir ? path.join(extractDir, topDir.name) : extractDir;
      await applyExtractedBundle(extractedRoot, pluginRoot);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const launcherSynced = await syncLauncherToSt(pluginRoot, stRoot).catch(() => false);
  resetUpdateCache();
  const after = await readInstalledVersion(pluginRoot);

  return {
    ok: true,
    method,
    previousCommitShort: before.commitShort,
    newCommitShort: after.commitShort,
    latestMessage: after.message,
    launcherSynced,
    needsRestart: true,
    message: `已更新到最新成品（${after.commitShort}），请重启 SillyTavern 生效（仅界面更新刷新浏览器即可）。`,
  };
}
