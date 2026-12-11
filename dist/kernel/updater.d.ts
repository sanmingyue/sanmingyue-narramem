export declare const DEFAULT_REPO = "sanmingyue/sanmingyue-narramem";
export declare const DEFAULT_DIST_BRANCH = "dist-plugin";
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
export declare function resetUpdateCache(): void;
export declare function readInstalledVersion(pluginRoot: string): Promise<InstalledVersionMeta>;
export interface FetchRemoteVersionOpts {
    repo?: string;
    branch?: string;
    fetchImpl?: typeof fetch;
}
/**
 * 读取远端 `dist-plugin` 分支的 `version.json`（优先 raw.githubusercontent.com，零 API 限流；失败回退 GitHub API）。
 */
export declare function fetchRemoteDistVersion(opts?: FetchRemoteVersionOpts): Promise<InstalledVersionMeta>;
export declare function checkForUpdates(pluginRoot: string, opts?: {
    force?: boolean;
    fetchImpl?: typeof fetch;
}): Promise<UpdateCheckResult>;
/**
 * 从解压好的预编译成品目录安全覆写插件核心内容（绝不触碰用户存档与 `server-main.js`）。
 */
export declare function applyExtractedBundle(extractedRoot: string, pluginRoot: string): Promise<void>;
/**
 * 一键原地更新叙忆：
 * - 若 `plugins/narramem` 是 `dist-plugin` git 仓库，走 `git fetch + reset --hard`；
 * - 否则自动下载 `dist-plugin` tar.gz 预编译成品包解压覆写；
 * - 同步刷新 `narramem-launcher` 前端启动扩展，全程不动 `server-main.js` 与 `data/` 用户存档。
 */
export declare function applyPluginUpdate(pluginRoot: string, stRoot: string, opts?: {
    fetchImpl?: typeof fetch;
    archiveUrlOverride?: string;
}): Promise<UpdateApplyResult>;
//# sourceMappingURL=updater.d.ts.map