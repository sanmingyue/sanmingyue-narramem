import fs from 'node:fs/promises';
import path from 'node:path';
import { NarramemError } from '@narramem/shared';
import { ensureDir, exists, readJsonSafe, sha256, writeAtomic, writeJsonAtomic } from './storage-adapter.js';
import { getGlobalKernelRoot } from './paths.js';

export const SENTINEL_START = '// [NARRAMEM-TAKEOVER:START]';
export const SENTINEL_END = '// [NARRAMEM-TAKEOVER:END]';

/**
 * 定位 SillyTavern src/server-main.js 中的 `app.get('/', ...)` 注册语句行首。
 * 抗小版本行号偏移，只要保留标准 Express 根路由定义即可精准命中。
 */
const ROOT_ROUTE_ANCHOR = /^(?=[ \t]*app\.get\(\s*['"]\/['"]\s*,)/m;

export interface TakeoverStateFile {
  enabled: boolean;
  mode: 'single-pin' | 'parallel' | 'disabled';
  updatedAt: string;
}

export interface PatchManifest {
  version: 1;
  target: string;
  backupFile: string;
  originalSha256: string;
  patchedSha256: string;
  stVersion: string;
  appliedAt: string;
}

export interface EnableTakeoverResult {
  ok: true;
  alreadyPatched: boolean;
  needsRestart: boolean;
  manifest: PatchManifest;
}

export interface DisableTakeoverResult {
  ok: true;
  restoreMode: 'byte-exact' | 'sentinel-strip' | 'already-clean';
  needsRestart: boolean;
  restoredSha256: string;
  warning?: string;
}

export interface VerifyTakeoverResult {
  enabled: boolean;
  mode: 'single-pin' | 'parallel' | 'disabled';
  hasSentinel: boolean;
  hasManifest: boolean;
  hasBackup: boolean;
  integrity: 'clean' | 'patched-intact' | 'st-upgraded-with-sentinel' | 'corrupted-backup';
  currentSha256: string;
  manifest: PatchManifest | null;
}

export function buildInjectBlock(eol: '\r\n' | '\n'): string {
  return [
    SENTINEL_START,
    "try { const _nm = await import('../plugins/narramem/dist/kernel/takeover-middleware.js'); _nm.attachNarramemTakeover?.(app, { shouldRedirectToLogin: typeof shouldRedirectToLogin === 'function' ? shouldRedirectToLogin : undefined, stPublicDir: typeof serverDirectory === 'string' ? path.join(serverDirectory, 'public') : undefined, dataRoot: globalThis.DATA_ROOT }); } catch (e) { console.warn('[narramem] takeover skipped:', e?.message || e); }",
    SENTINEL_END,
    '',
  ].join(eol);
}

function detectEol(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function hasSentinelBlock(text: string): boolean {
  return text.includes(SENTINEL_START) && text.includes(SENTINEL_END);
}

function stripSentinelBlock(text: string): string {
  // 匹配从 SENTINEL_START 所在行首到 SENTINEL_END 所在行尾（含一个尾随换行）
  const escapedStart = SENTINEL_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedEnd = SENTINEL_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`[ \\t]*${escapedStart}[\\s\\S]*?${escapedEnd}[ \\t]*(?:\\r?\\n)?`, 'g');
  return text.replace(re, '');
}

async function readStVersion(stRoot: string): Promise<string> {
  const pkg = await readJsonSafe<{ version?: string }>(path.join(stRoot, 'package.json'), {});
  return pkg.version || 'unknown';
}

function getKernelFiles(dataRoot?: string) {
  const kernelRoot = getGlobalKernelRoot(dataRoot);
  return {
    kernelRoot,
    statePath: path.join(kernelRoot, 'takeover.json'),
    manifestPath: path.join(kernelRoot, 'patch-manifest.json'),
    backupDir: path.join(kernelRoot, 'patch-backups'),
    backupFileRel: path.join('patch-backups', 'server-main.js.orig'),
    backupFileAbs: path.join(kernelRoot, 'patch-backups', 'server-main.js.orig'),
  };
}

/**
 * 启用单针底层启动接管：
 * 1. 计算原 src/server-main.js SHA-256 并写入完整原字节备份；
 * 2. 在 app.get('/', ...) 前注入带 try/catch 防崩护栏的 3 行哨兵块；
 * 3. 记录 patch-manifest.json 与 takeover.json。
 */
export async function enableTakeover(stRoot: string, dataRoot?: string): Promise<EnableTakeoverResult> {
  const targetRel = path.join('src', 'server-main.js');
  const targetAbs = path.join(stRoot, targetRel);
  if (!(await exists(targetAbs))) {
    throw new NarramemError('NOT_FOUND', `未找到 SillyTavern 核心文件：${targetAbs}`, 404);
  }

  const files = getKernelFiles(dataRoot);
  await ensureDir(files.backupDir);

  const rawBuf = await fs.readFile(targetAbs);
  const rawText = rawBuf.toString('utf8');
  const existingManifest = await readJsonSafe<PatchManifest | null>(files.manifestPath, null);

  // 幂等：已打过哨兵块，只把开关置为 enabled
  if (hasSentinelBlock(rawText)) {
    const manifest: PatchManifest = existingManifest ?? {
      version: 1,
      target: targetRel,
      backupFile: files.backupFileRel,
      originalSha256: 'unknown',
      patchedSha256: sha256(rawBuf),
      stVersion: await readStVersion(stRoot),
      appliedAt: new Date().toISOString(),
    };
    await writeJsonAtomic(files.statePath, {
      enabled: true,
      mode: 'single-pin',
      updatedAt: new Date().toISOString(),
    } satisfies TakeoverStateFile);
    return { ok: true, alreadyPatched: true, needsRestart: false, manifest };
  }

  const anchorMatch = ROOT_ROUTE_ANCHOR.exec(rawText);
  if (!anchorMatch || anchorMatch.index === undefined) {
    throw new NarramemError(
      'TAKEOVER_ANCHOR_NOT_FOUND',
      '无法在 src/server-main.js 中定位 app.get("/", ...) 锚点，已中止以保护原文件。',
      500,
    );
  }

  const eol = detectEol(rawText);
  const inject = buildInjectBlock(eol);
  const patchedText = rawText.slice(0, anchorMatch.index) + inject + rawText.slice(anchorMatch.index);
  const patchedBuf = Buffer.from(patchedText, 'utf8');

  const originalSha256 = sha256(rawBuf);
  const patchedSha256 = sha256(patchedBuf);
  const stVersion = await readStVersion(stRoot);

  // 1. 先原子落盘原始字节备份
  await writeAtomic(files.backupFileAbs, rawBuf);
  // 2. 写 manifest
  const manifest: PatchManifest = {
    version: 1,
    target: targetRel,
    backupFile: files.backupFileRel,
    originalSha256,
    patchedSha256,
    stVersion,
    appliedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(files.manifestPath, manifest);
  // 3. 原子写入打过补丁的 server-main.js
  await writeAtomic(targetAbs, patchedBuf);
  // 4. 开启接管开关
  await writeJsonAtomic(files.statePath, {
    enabled: true,
    mode: 'single-pin',
    updatedAt: new Date().toISOString(),
  } satisfies TakeoverStateFile);

  return { ok: true, alreadyPatched: false, needsRestart: true, manifest };
}

/**
 * 关闭底层接管并 100% 还原 SillyTavern 原版文件：
 * - 若文件哈希与 patchedSha256 一致且备份校验通过：执行 100% 字节级还原 (byte-exact)；
 * - 若期间用户升级过 ST 导致哈希变更：严禁覆盖旧备份，改用哨兵块精准剥离 (sentinel-strip)。
 */
export async function disableAndRestoreTakeover(
  stRoot: string,
  dataRoot?: string,
): Promise<DisableTakeoverResult> {
  const targetAbs = path.join(stRoot, 'src', 'server-main.js');
  if (!(await exists(targetAbs))) {
    throw new NarramemError('NOT_FOUND', `未找到 SillyTavern 核心文件：${targetAbs}`, 404);
  }

  const files = getKernelFiles(dataRoot);
  await ensureDir(files.kernelRoot);

  // 第一时间将运行开关置为关闭（未重启前刷新即可立刻退回原版）
  await writeJsonAtomic(files.statePath, {
    enabled: false,
    mode: 'disabled',
    updatedAt: new Date().toISOString(),
  } satisfies TakeoverStateFile);

  const currentBuf = await fs.readFile(targetAbs);
  const currentText = currentBuf.toString('utf8');
  const currentSha256 = sha256(currentBuf);

  if (!hasSentinelBlock(currentText)) {
    await fs.unlink(files.manifestPath).catch(() => {});
    return {
      ok: true,
      restoreMode: 'already-clean',
      needsRestart: false,
      restoredSha256: currentSha256,
    };
  }

  const manifest = await readJsonSafe<PatchManifest | null>(files.manifestPath, null);
  const hasBackup = await exists(files.backupFileAbs);

  // 路径 A：字节级无痕还原
  if (manifest && hasBackup && currentSha256 === manifest.patchedSha256) {
    const backupBuf = await fs.readFile(files.backupFileAbs);
    if (sha256(backupBuf) === manifest.originalSha256) {
      await writeAtomic(targetAbs, backupBuf);
      const verifyBuf = await fs.readFile(targetAbs);
      const restoredSha256 = sha256(verifyBuf);
      if (restoredSha256 !== manifest.originalSha256) {
        throw new NarramemError(
          'TAKEOVER_HASH_MISMATCH',
          '还原后文件 SHA-256 校验未通过，请手动检查 backup 文件。',
          500,
        );
      }
      await fs.unlink(files.manifestPath).catch(() => {});
      return {
        ok: true,
        restoreMode: 'byte-exact',
        needsRestart: true,
        restoredSha256,
      };
    }
  }

  // 路径 B：ST 已升级或备份缺失，精准剥离哨兵块（绝不拿旧备份覆盖新版 ST）
  const strippedText = stripSentinelBlock(currentText);
  const strippedBuf = Buffer.from(strippedText, 'utf8');
  await writeAtomic(targetAbs, strippedBuf);
  await fs.unlink(files.manifestPath).catch(() => {});

  return {
    ok: true,
    restoreMode: 'sentinel-strip',
    needsRestart: true,
    restoredSha256: sha256(strippedBuf),
    warning: '检测到 SillyTavern 核心文件已发生版本变更或备份缺失，已安全剥离叙忆哨兵块以保护新版文件。',
  };
}

export async function verifyTakeover(stRoot: string, dataRoot?: string): Promise<VerifyTakeoverResult> {
  const targetAbs = path.join(stRoot, 'src', 'server-main.js');
  const files = getKernelFiles(dataRoot);
  const state = await readJsonSafe<TakeoverStateFile>(files.statePath, {
    enabled: false,
    mode: 'disabled',
    updatedAt: '',
  });
  const manifest = await readJsonSafe<PatchManifest | null>(files.manifestPath, null);
  const hasBackup = await exists(files.backupFileAbs);

  const currentBuf = await fs.readFile(targetAbs);
  const currentText = currentBuf.toString('utf8');
  const currentSha256 = sha256(currentBuf);
  const hasSentinel = hasSentinelBlock(currentText);

  let integrity: VerifyTakeoverResult['integrity'] = 'clean';
  if (hasSentinel) {
    if (manifest && hasBackup) {
      const backupBuf = await fs.readFile(files.backupFileAbs);
      if (sha256(backupBuf) !== manifest.originalSha256) {
        integrity = 'corrupted-backup';
      } else if (currentSha256 === manifest.patchedSha256) {
        integrity = 'patched-intact';
      } else {
        integrity = 'st-upgraded-with-sentinel';
      }
    } else {
      integrity = 'st-upgraded-with-sentinel';
    }
  }

  return {
    enabled: Boolean(state.enabled),
    mode: state.mode || (state.enabled ? 'single-pin' : 'disabled'),
    hasSentinel,
    hasManifest: Boolean(manifest),
    hasBackup,
    integrity,
    currentSha256,
    manifest,
  };
}
