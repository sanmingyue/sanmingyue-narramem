import fs from 'node:fs/promises';
import path from 'node:path';
import type { Router, Request, Response } from 'express';
import { NarramemError } from '@narramem/shared';
import {
  BUILTIN_AGENT_PRESET,
  BUILTIN_AGENT_PRESET_ID,
  detectPresetConflicts,
  extractSamplingFromStPreset,
  inspectPresetEntries,
  type StPresetJson,
} from '@narramem/prompt-core';
import { splitFront } from '@narramem/world-core';
import { parseVarDecl } from '@narramem/vars-core';
import { getUserHandle, getUserNarramemRoot, sanitizeSegment, type StRequestLike } from '../kernel/paths.js';
import { exists, readJsonSafe, readTextSafe, writeAtomic, writeJsonAtomic } from '../kernel/storage-adapter.js';
import { bootstrapSave, listWorlds, readCardMeta, readSaveConfig, scanWorldCardFiles } from '../world/world-service.js';
import { importPngBufferSmart, listStLibraryCards, stLibraryPngFileName } from '../studio/st-library-sync.js';
import { readPresentNames, readSceneMeta } from './scribe-lander.js';
import {
  eraseTurn,
  listTurnNumbers,
  listVersions,
  pickVersion,
  readStaleQueue,
  rewindTo,
  turnBodyPath,
  turnInputPath,
} from './snapshot-manager.js';
import type { PresetRuntimeConfig, TurnOrchestrator } from './turn-driver.js';

async function resolveStPresetsDir(stReq: StRequestLike): Promise<string> {
  const dirs = stReq.user?.directories;
  if (dirs?.openaiSettings) return dirs.openaiSettings;
  if (dirs?.root) return path.join(dirs.root, 'OpenAI Settings');
  return path.join(process.cwd(), 'data', 'default-user', 'OpenAI Settings');
}

interface SavedPresetOverride {
  enabledOverrides?: Record<string, boolean>;
  samplingOverrides?: Record<string, number | string>;
}

async function readAllPresetOverrides(userRoot: string): Promise<Record<string, SavedPresetOverride>> {
  return readJsonSafe<Record<string, SavedPresetOverride>>(path.join(userRoot, 'preset-overrides.json'), {});
}

async function writeAllPresetOverrides(userRoot: string, data: Record<string, SavedPresetOverride>): Promise<void> {
  await writeJsonAtomic(path.join(userRoot, 'preset-overrides.json'), data);
}

async function loadStPresetByName(stReq: StRequestLike, name: string): Promise<StPresetJson | undefined> {
  const target = String(name || '').replace(/\.json$/i, '');
  if (!target) return undefined;
  if (target === BUILTIN_AGENT_PRESET_ID || target === '__narramem_agent_preset__') {
    return BUILTIN_AGENT_PRESET;
  }
  const dir = await resolveStPresetsDir(stReq);
  if (!(await exists(dir))) return undefined;
  const files = (await fs.readdir(dir)).filter((f) => f.toLowerCase().endsWith('.json'));
  const matched =
    files.find((f) => f.replace(/\.json$/i, '') === target) ||
    files.find((f) => f.replace(/\.json$/i, '').trim() === target.trim());
  if (!matched) return undefined;
  return readJsonSafe<StPresetJson | undefined>(path.join(dir, matched), undefined);
}

export function registerRuntimeRoutes(
  router: Router,
  orchestrator: TurnOrchestrator,
  opts: { dataRoot?: string } = {},
): void {
  // 1. 统一角色卡库：叙忆原生世界书 + 原生 SillyTavern 角色卡库（清晰区分叙忆原生 vs 酒馆原卡）
  router.get('/worlds', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const root = getUserNarramemRoot(stReq, opts.dataRoot);
      const rawWorlds = await listWorlds(root);
      const worldNames = new Set(rawWorlds.map((w) => w.name));
      const stLibraryCards = await listStLibraryCards(stReq.user?.directories, worldNames);
      const syncedFiles = new Set(stLibraryCards.filter((c) => c.kind === 'narramem').map((c) => c.fileName));
      const worlds = rawWorlds.map((w) => {
        const expectedFile = stLibraryPngFileName(w.name);
        return {
          ...w,
          stSynced: syncedFiles.has(expectedFile),
          stFileName: expectedFile,
        };
      });
      res.json({ ok: true, worlds, stLibraryCards });
    } catch (err: any) {
      res.status(500).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 1b. 当前世界书全部只读条目（供游玩页右侧「世界书」标签直接查阅，无需切页进写卡工坊）
  router.get('/worlds/:world/entries', async (req: Request, res: Response) => {
    try {
      const root = getUserNarramemRoot(req as unknown as StRequestLike, opts.dataRoot);
      const worldName = sanitizeSegment(String(req.params.world || ''), 60);
      const worldDir = path.join(root, 'worlds', worldName);
      if (!(await exists(worldDir))) {
        res.status(404).json({ ok: false, message: '世界书不存在' });
        return;
      }
      const cards = await scanWorldCardFiles(worldDir);
      const entries = await Promise.all(
        cards
          .filter((c) => c.type !== '变量')
          .map(async (c) => {
            const raw = await readTextSafe(path.join(worldDir, c.relPath));
            const { meta, body } = splitFront(raw);
            return {
              path: c.relPath,
              title: String(meta.title || meta.name || c.name || path.basename(c.relPath, '.md')),
              type: c.type || '条目',
              always: c.type === '世界' || Boolean(meta.always || meta['常驻'] || meta['加载'] === '常驻'),
              tags: c.tags || [],
              summary: c.summary || body.replace(/\s+/g, ' ').trim().slice(0, 110),
              content: body.trim(),
            };
          }),
      );
      res.json({ ok: true, worldName, entries });
    } catch (err: any) {
      res.status(500).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 2. 存档列表
  router.get('/saves', async (req: Request, res: Response) => {
    try {
      const root = getUserNarramemRoot(req as unknown as StRequestLike, opts.dataRoot);
      const savesRoot = path.join(root, 'saves');
      if (!(await exists(savesRoot))) {
        res.json({ ok: true, saves: [] });
        return;
      }
      const entries = await fs.readdir(savesRoot, { withFileTypes: true });
      const saves: Array<Record<string, unknown>> = [];
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.')) continue;
        const saveDir = path.join(savesRoot, e.name);
        const cfg = await readSaveConfig(saveDir);
        const turns = await listTurnNumbers(saveDir);
        const sceneMeta = await readSceneMeta(saveDir);
        const present = await readPresentNames(saveDir);
        const stat = await fs.stat(saveDir);
        saves.push({
          saveId: e.name,
          worldBook: cfg.worldBook,
          userRole: cfg.userRole,
          turns: turns.length > 0 ? Math.max(...turns) : 0,
          day: sceneMeta.day || 1,
          location: sceneMeta.location || '',
          time: sceneMeta.time || '',
          present,
          updatedAt: stat.mtime.toISOString(),
        });
      }
      saves.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      res.json({ ok: true, saves });
    } catch (err: any) {
      res.status(500).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 3. 零 Token 开新局建档
  router.post('/saves/bootstrap', async (req: Request, res: Response) => {
    try {
      const root = getUserNarramemRoot(req as unknown as StRequestLike, opts.dataRoot);
      const { worldName, userRole, roleSource, openingName, saveId } = req.body || {};
      const out = await bootstrapSave(root, { worldName, userRole, roleSource, openingName, saveId });
      res.json({ ok: true, ...out });
    } catch (err: any) {
      const status = err instanceof NarramemError ? err.status : 500;
      res.status(status).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 4. 读取存档全部楼层、角色当前状态、变量与待补信息
  router.get('/saves/:saveId/turns', async (req: Request, res: Response) => {
    try {
      const root = getUserNarramemRoot(req as unknown as StRequestLike, opts.dataRoot);
      const saveId = sanitizeSegment(req.params.saveId || '', 50);
      const saveDir = path.join(root, 'saves', saveId);
      if (!(await exists(saveDir))) {
        res.status(404).json({ ok: false, message: '存档不存在' });
        return;
      }
      const cfg = await readSaveConfig(saveDir);
      const nums = await listTurnNumbers(saveDir);
      const turns = await Promise.all(
        nums.map(async (n) => {
          const input = (await readTextSafe(turnInputPath(saveDir, n))).trim();
          const body = (await readTextSafe(turnBodyPath(saveDir, n))).trim();
          const ver = await listVersions(saveDir, n);
          return {
            turn: n,
            input,
            body,
            versions: ver.list.length || (body ? 1 : 0),
            at: ver.current || (body ? 1 : 0),
          };
        }),
      );
      const present = await readPresentNames(saveDir);
      const characters: Array<{ name: string; content: string; present: boolean }> = [];
      const charDir = path.join(saveDir, 'characters');
      if (await exists(charDir)) {
        for (const f of (await fs.readdir(charDir)).filter((x) => x.endsWith('.md')).sort()) {
          const name = f.replace(/\.md$/i, '');
          characters.push({
            name,
            content: await readTextSafe(path.join(charDir, f)),
            present: present.includes(name),
          });
        }
      }
      const worldDir = path.join(root, 'worlds', cfg.worldBook);
      const cardMeta = await readCardMeta(worldDir);
      let varSchema: unknown = null;
      if (await exists(worldDir)) {
        const worldCards = await scanWorldCardFiles(worldDir).catch(() => []);
        const varCard = worldCards.find((c) => c.type === '变量');
        if (varCard) {
          const rawVar = await readTextSafe(path.join(worldDir, varCard.relPath));
          const parsed = parseVarDecl(rawVar);
          varSchema = {
            groups: parsed.groups,
            rules: parsed.rules,
            panels: parsed.panels,
          };
        }
      }
      const stReq = req as unknown as StRequestLike;
      const activeRun = orchestrator.getRun(`${getUserHandle(stReq)}::${saveId}`);
      res.json({
        ok: true,
        config: cfg,
        turns,
        running: Boolean(activeRun && !activeRun.isFinished),
        scene: await readTextSafe(path.join(saveDir, 'scene.md')),
        sceneMeta: await readSceneMeta(saveDir),
        present,
        vars: await readJsonSafe(path.join(saveDir, '变量.json'), {}),
        varSchema,
        characters,
        stale: await readStaleQueue(saveDir),
        bodyStyles: cardMeta['正文样式'] || [],
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 4b. 保留玩家熟悉的手改正文操作（编辑指定楼层正文）
  router.patch('/saves/:saveId/turns/:turn', async (req: Request, res: Response) => {
    try {
      const root = getUserNarramemRoot(req as unknown as StRequestLike, opts.dataRoot);
      const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
      const turn = Number.parseInt(String(req.params.turn || '0'), 10);
      const body = String(req.body?.body ?? '');
      if (Number.isNaN(turn) || turn < 0) {
        res.status(400).json({ ok: false, message: '轮次号无效' });
        return;
      }
      await writeAtomic(turnBodyPath(saveDir, turn), body.trimEnd() + '\n');
      res.json({ ok: true, turn });
    } catch (err: any) {
      res.status(500).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 5. 按需一键导出为传统 SillyTavern .jsonl（零运行时污染替代方案）
  router.get('/saves/:saveId/export-jsonl', async (req: Request, res: Response) => {
    try {
      const root = getUserNarramemRoot(req as unknown as StRequestLike, opts.dataRoot);
      const saveId = sanitizeSegment(req.params.saveId || '', 50);
      const saveDir = path.join(root, 'saves', saveId);
      const cfg = await readSaveConfig(saveDir);
      const nums = await listTurnNumbers(saveDir);
      const lines: string[] = [
        JSON.stringify({
          user_name: cfg.userRole,
          character_name: cfg.worldBook,
          create_date: new Date().toISOString(),
          chat_metadata: { exported_by: 'narramem', save_id: saveId },
        }),
      ];
      for (const n of nums) {
        const u = (await readTextSafe(turnInputPath(saveDir, n))).trim();
        const a = (await readTextSafe(turnBodyPath(saveDir, n))).trim();
        if (n > 0 && u) {
          lines.push(JSON.stringify({ name: cfg.userRole, is_user: true, is_system: false, mes: u }));
        }
        if (a) {
          lines.push(JSON.stringify({ name: cfg.worldBook, is_user: false, is_system: false, mes: a }));
        }
      }
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(saveId)}.jsonl"`);
      res.send(lines.join('\n') + '\n');
    } catch (err: any) {
      res.status(500).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 6. 读取内置 Agent 预设 + 用户 SillyTavern 原生预设列表与冲突巡检（只读不破坏原文件）
  router.get('/st-presets', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
      const allOverrides = await readAllPresetOverrides(userRoot);
      const presets: Array<Record<string, unknown>> = [];

      // 内置「叙忆 · Agent 预设（三明月原著）」，玩家可自由开关条目，选自己的 ST 预设时会被 100% 替换
      const builtinOv = allOverrides[BUILTIN_AGENT_PRESET_ID] || {};
      presets.push({
        name: BUILTIN_AGENT_PRESET_ID,
        isBuiltin: true,
        sampling: { ...extractSamplingFromStPreset(BUILTIN_AGENT_PRESET), ...(builtinOv.samplingOverrides || {}) },
        conflicts: [],
        promptCount: BUILTIN_AGENT_PRESET.prompts?.length || 0,
        overrideCount: Object.keys(builtinOv.enabledOverrides || {}).length,
      });

      const dir = await resolveStPresetsDir(stReq);
      if (await exists(dir)) {
        const files = (await fs.readdir(dir)).filter((f) => f.toLowerCase().endsWith('.json')).sort();
        for (const f of files) {
          const j = await readJsonSafe<StPresetJson | null>(path.join(dir, f), null);
          if (!j) continue;
          const name = f.replace(/\.json$/i, '');
          const ov = allOverrides[name] || {};
          presets.push({
            name,
            isBuiltin: false,
            sampling: { ...extractSamplingFromStPreset(j), ...(ov.samplingOverrides || {}) },
            conflicts: detectPresetConflicts(j, ov.enabledOverrides),
            promptCount: Array.isArray(j.prompts) ? j.prompts.length : 0,
            overrideCount: Object.keys(ov.enabledOverrides || {}).length,
          });
        }
      }
      res.json({ ok: true, presets });
    } catch (err: any) {
      res.status(500).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 6b. 读取单个预设的完整条目列表（含默认开关、无损覆盖状态、冲突标示与采样参数）
  router.get('/st-presets/:name/detail', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
      const name = String(req.params.name || '');
      const preset = await loadStPresetByName(stReq, name);
      if (!preset) {
        res.status(404).json({ ok: false, message: `未找到预设：${name}` });
        return;
      }
      const allOverrides = await readAllPresetOverrides(userRoot);
      const ov = allOverrides[name] || {};
      const inspected = inspectPresetEntries(preset, {
        enabledOverrides: ov.enabledOverrides,
        autoMuteConflicts: true,
      });
      res.json({
        ok: true,
        name,
        isBuiltin: name === BUILTIN_AGENT_PRESET_ID,
        entries: inspected.entries,
        conflicts: inspected.conflicts,
        defaultSampling: inspected.defaultSampling,
        samplingOverrides: ov.samplingOverrides || {},
        enabledOverrides: ov.enabledOverrides || {},
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 6c. 保存或重置单个预设的无损覆盖（仅写叙忆侧 preset-overrides.json，绝不修改 ST 原预设）
  router.put('/st-presets/:name/overrides', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
      const name = String(req.params.name || '');
      const allOverrides = await readAllPresetOverrides(userRoot);
      const prev = allOverrides[name] || {};
      const next: SavedPresetOverride = {
        enabledOverrides:
          req.body?.enabledOverrides !== undefined ? req.body.enabledOverrides : prev.enabledOverrides || {},
        samplingOverrides:
          req.body?.samplingOverrides !== undefined ? req.body.samplingOverrides : prev.samplingOverrides || {},
      };
      allOverrides[name] = next;
      await writeAllPresetOverrides(userRoot, allOverrides);
      res.json({ ok: true, name, overrides: next });
    } catch (err: any) {
      res.status(400).json({ ok: false, message: err?.message || String(err) });
    }
  });

  router.delete('/st-presets/:name/overrides', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const userRoot = getUserNarramemRoot(stReq, opts.dataRoot);
      const name = String(req.params.name || '');
      const allOverrides = await readAllPresetOverrides(userRoot);
      delete allOverrides[name];
      await writeAllPresetOverrides(userRoot, allOverrides);
      res.json({ ok: true, name });
    } catch (err: any) {
      res.status(400).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 7. 发起单轮（NDJSON 流式；自动合并 preset-overrides.json）
  router.post('/turn', async (req: Request, res: Response) => {
    const stReq = req as unknown as StRequestLike;
    const userHandle = getUserHandle(stReq);
    const root = getUserNarramemRoot(stReq, opts.dataRoot);
    const body = req.body || {};
    const saveId = sanitizeSegment(String(body.saveId || ''), 50);

    let presetConfig: PresetRuntimeConfig | undefined = body.presetConfig;
    const presetName = String(body.stPresetName || BUILTIN_AGENT_PRESET_ID);
    if (!presetConfig || presetConfig.mode === 'st-preset') {
      const loaded = await loadStPresetByName(stReq, presetName);
      if (loaded) {
        const allOv = await readAllPresetOverrides(root);
        const ov = allOv[presetName] || {};
        presetConfig = {
          mode: 'st-preset',
          stPreset: loaded,
          mutedIdentifiers: Array.isArray(body.mutedIdentifiers) ? body.mutedIdentifiers : [],
          unmutedIdentifiers: Array.isArray(body.unmutedIdentifiers) ? body.unmutedIdentifiers : [],
          enabledOverrides: { ...(ov.enabledOverrides || {}), ...(body.enabledOverrides || {}) },
          samplingOverrides: { ...(ov.samplingOverrides || {}), ...(body.samplingOverrides || {}) },
          autoMuteConflicts: body.autoMuteConflicts !== false,
          recentTurnsKeep: Number(body.recentTurnsKeep || 2),
        };
      }
    }

    const run = orchestrator.startTurn({
      userHandle,
      userNarramemRoot: root,
      userDirs: stReq.user?.directories,
      saveId,
      inputText: String(body.text || ''),
      tier: Number(body.tier || 1),
      note: body.note ? String(body.note) : undefined,
      redoTurn: body.redo ? Number(body.redo) : undefined,
      redoAsk: body.ask ? String(body.ask) : undefined,
      narr: body.narr ? String(body.narr) : undefined,
      presetConfig,
    });

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    for await (const ev of run.subscribe(0)) {
      if (res.writableEnded) break;
      res.write(`${JSON.stringify(ev)}\n`);
    }
    if (!res.writableEnded) res.end();
  });

  // 7b. 提示词组装预览（不调模型，自动套用 preset-overrides.json）
  router.post('/saves/:saveId/preview-prompt', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const root = getUserNarramemRoot(stReq, opts.dataRoot);
      const saveId = sanitizeSegment(req.params.saveId || '', 50);
      const body = req.body || {};
      let presetConfig: PresetRuntimeConfig | undefined = body.presetConfig;
      const presetName = String(body.stPresetName || BUILTIN_AGENT_PRESET_ID);
      if (!presetConfig || presetConfig.mode === 'st-preset') {
        const loaded = await loadStPresetByName(stReq, presetName);
        if (loaded) {
          const allOv = await readAllPresetOverrides(root);
          const ov = allOv[presetName] || {};
          presetConfig = {
            mode: 'st-preset',
            stPreset: loaded,
            mutedIdentifiers: Array.isArray(body.mutedIdentifiers) ? body.mutedIdentifiers : [],
            unmutedIdentifiers: Array.isArray(body.unmutedIdentifiers) ? body.unmutedIdentifiers : [],
            enabledOverrides: { ...(ov.enabledOverrides || {}), ...(body.enabledOverrides || {}) },
            samplingOverrides: { ...(ov.samplingOverrides || {}), ...(body.samplingOverrides || {}) },
            autoMuteConflicts: body.autoMuteConflicts !== false,
            recentTurnsKeep: Number(body.recentTurnsKeep || 2),
          };
        }
      }
      const preview = await orchestrator.previewPrompt({
        userNarramemRoot: root,
        saveId,
        inputText: body.text ? String(body.text) : undefined,
        tier: Number(body.tier || 1),
        presetConfig,
      });
      res.json({ ok: true, ...preview });
    } catch (err: any) {
      res.status(400).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 8. 断线续流 /follow & 中止
  router.get('/follow', async (req: Request, res: Response) => {
    const stReq = req as unknown as StRequestLike;
    const saveId = sanitizeSegment(String(req.query.saveId || ''), 50);
    const cursor = Number(req.query.cursor || 0);
    const run = orchestrator.getRun(`${getUserHandle(stReq)}::${saveId}`);
    if (!run) {
      res.status(404).json({ ok: false, message: '没有正在进行的生成任务' });
      return;
    }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    for await (const ev of run.subscribe(cursor)) {
      if (res.writableEnded) break;
      res.write(`${JSON.stringify(ev)}\n`);
    }
    if (!res.writableEnded) res.end();
  });

  router.post('/saves/:saveId/stop', (req: Request, res: Response) => {
    const stReq = req as unknown as StRequestLike;
    const saveId = sanitizeSegment(req.params.saveId || '', 50);
    const key = `${getUserHandle(stReq)}::${saveId}`;
    res.json({ ok: true, stoppedWriter: orchestrator.stopWriter(key), stoppedBg: orchestrator.stopBackground(key) });
  });

  // 9. 多版本切换 / 撤销 / 退回任意楼 / 读取状态
  router.post('/saves/:saveId/version', async (req: Request, res: Response) => {
    try {
      const root = getUserNarramemRoot(req as unknown as StRequestLike, opts.dataRoot);
      const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
      const { turn, nth } = req.body || {};
      const text = await pickVersion(saveDir, Number(turn), Number(nth));
      res.json({ ok: true, text, meta: await listVersions(saveDir, Number(turn)) });
    } catch (err: any) {
      res.status(400).json({ ok: false, message: err?.message || String(err) });
    }
  });

  router.post('/saves/:saveId/erase', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const saveId = sanitizeSegment(req.params.saveId || '', 50);
      const saveKey = `${getUserHandle(stReq)}::${saveId}`;
      orchestrator.stopWriter(saveKey);
      orchestrator.stopBackground(saveKey);
      await orchestrator.waitStateIdle(saveKey, 10_000);
      const root = getUserNarramemRoot(stReq, opts.dataRoot);
      const saveDir = path.join(root, 'saves', saveId);
      await eraseTurn(saveDir, Number(req.body?.turn));
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ ok: false, message: err?.message || String(err) });
    }
  });

  router.post('/saves/:saveId/rewind', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const saveId = sanitizeSegment(req.params.saveId || '', 50);
      const saveKey = `${getUserHandle(stReq)}::${saveId}`;
      orchestrator.stopWriter(saveKey);
      orchestrator.stopBackground(saveKey);
      await orchestrator.waitStateIdle(saveKey, 10_000);
      const root = getUserNarramemRoot(stReq, opts.dataRoot);
      const saveDir = path.join(root, 'saves', saveId);
      const out = await rewindTo(saveDir, Number(req.body?.toTurn));
      orchestrator.eventBus.emit('archive:rewound', {
        userHandle: getUserHandle(stReq),
        saveId,
        toTurn: Number(req.body?.toTurn),
      });
      res.json({ ok: true, ...out });
    } catch (err: any) {
      res.status(400).json({ ok: false, message: err?.message || String(err) });
    }
  });

  router.get('/saves/:saveId/state', async (req: Request, res: Response) => {
    try {
      const root = getUserNarramemRoot(req as unknown as StRequestLike, opts.dataRoot);
      const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
      const turns = await listTurnNumbers(saveDir);
      const lastTurn = turns.length > 0 ? turns[turns.length - 1]! : 0;
      res.json({
        ok: true,
        turns,
        lastTurn,
        lastBody: await readTextSafe(turnBodyPath(saveDir, lastTurn)),
        scene: await readTextSafe(path.join(saveDir, 'scene.md')),
        vars: await readJsonSafe(path.join(saveDir, '变量.json'), {}),
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 10. 加写三镜头（hold / zoom / her，NDJSON 流式，不推进时间）
  router.post('/lens', async (req: Request, res: Response) => {
    const stReq = req as unknown as StRequestLike;
    const userHandle = getUserHandle(stReq);
    const root = getUserNarramemRoot(stReq, opts.dataRoot);
    const body = req.body || {};
    const saveId = sanitizeSegment(String(body.saveId || ''), 50);
    const mode = body.lensMode === 'zoom' || body.lensMode === 'her' ? body.lensMode : 'hold';

    const run = orchestrator.startLens({
      userHandle,
      userNarramemRoot: root,
      userDirs: stReq.user?.directories,
      saveId,
      turn: Number(body.turn || 0),
      lensMode: mode,
      words: Number(body.words || 700),
      quote: body.quote ? String(body.quote) : undefined,
      targetChar: body.targetChar ? String(body.targetChar) : undefined,
      appendToTurn: body.appendToTurn !== false,
    });

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    for await (const ev of run.subscribe(0)) {
      if (res.writableEnded) break;
      res.write(`${JSON.stringify(ev)}\n`);
    }
    if (!res.writableEnded) res.end();
  });

  // 11. 面板开关配置读写（档位 / 设计师 / 插画模式 / 场外推进 / 场外写手）
  router.get('/saves/:saveId/panel', async (req: Request, res: Response) => {
    try {
      const root = getUserNarramemRoot(req as unknown as StRequestLike, opts.dataRoot);
      const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
      const panel = await readJsonSafe<Record<string, any>>(path.join(saveDir, '面板.json'), {
        tier: 1,
        words: 0,
        插画: '关',
        张数: 1,
        设计师: '开',
        推进: '开',
        场外: '开',
      });
      res.json({ ok: true, panel });
    } catch (err: any) {
      res.status(500).json({ ok: false, message: err?.message || String(err) });
    }
  });

  router.post('/saves/:saveId/panel', async (req: Request, res: Response) => {
    try {
      const root = getUserNarramemRoot(req as unknown as StRequestLike, opts.dataRoot);
      const saveDir = path.join(root, 'saves', sanitizeSegment(req.params.saveId || '', 50));
      const panelPath = path.join(saveDir, '面板.json');
      const prev = await readJsonSafe<Record<string, any>>(panelPath, {
        tier: 1,
        words: 0,
        插画: '关',
        张数: 1,
        设计师: '开',
        推进: '开',
        场外: '开',
      });
      const next = { ...prev, ...(req.body || {}) };
      await writeJsonAtomic(panelPath, next);
      res.json({ ok: true, panel: next });
    } catch (err: any) {
      res.status(400).json({ ok: false, message: err?.message || String(err) });
    }
  });

  // 12. 智能导入 PNG 角色卡：叙忆原生 PNG 100% 无损还原，传统 ST PNG 精准拆包（base64 上传）
  router.post('/worlds/import-st-png', async (req: Request, res: Response) => {
    try {
      const stReq = req as unknown as StRequestLike;
      const root = getUserNarramemRoot(stReq, opts.dataRoot);
      const b64 = String(req.body?.pngBase64 || '').replace(/^data:image\/png;base64,/, '');
      if (!b64) {
        res.status(400).json({ ok: false, message: '请提供 PNG 图片的 base64 数据' });
        return;
      }
      const buf = Buffer.from(b64, 'base64');
      const worldsRoot = path.join(root, 'worlds');
      const result = await importPngBufferSmart(
        buf,
        worldsRoot,
        req.body?.worldName ? String(req.body.worldName) : undefined,
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, message: err?.message || String(err) });
    }
  });
}
