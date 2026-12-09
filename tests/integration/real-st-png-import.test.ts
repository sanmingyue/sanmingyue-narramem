import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { importStPngToWorld } from '../../server-plugin/src/world/world-service.js';
import { auditWorldCard } from '../../server-plugin/src/studio/card-auditor.js';
import { exportWorldToStPng } from '../../server-plugin/src/studio/st-png-exporter.js';

const tmpDirs: string[] = [];

afterEach(async () => {
  while (tmpDirs.length > 0) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('M03 + M11 SillyTavern PNG Card Unpacking Regression', () => {
  it('separates constant vs keyword entries and unpacks cleanly (plus optional local PNG corpus)', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nm-png-reg-'));
    tmpDirs.push(root);

    // 1. 自包含标准 ST PNG 夹具回归（任意环境零依赖必跑）
    const srcWorld = path.join(root, 'src-world');
    await fs.mkdir(srcWorld, { recursive: true });
    await fs.writeFile(path.join(srcWorld, '世界.md'), '---\ntype: 世界\nalways: true\n---\n暮春江南古镇。\n', 'utf8');
    await fs.writeFile(path.join(srcWorld, '传闻.md'), '---\ntype: 条目\ntags: [茶馆, 剑谱]\n---\n旧城茶馆流传一卷残谱。\n', 'utf8');
    await fs.writeFile(path.join(srcWorld, '开场白_01.md'), '---\ntype: 开场白\n---\n细雨落青石，檐下灯火微明。\n', 'utf8');

    const pngBuf = await exportWorldToStPng(srcWorld, '古镇剑影');
    const res = await importStPngToWorld(root, pngBuf, '古镇剑影_拆包');
    const audit = await auditWorldCard(res.worldDir, res.worldName);
    expect(res.readyToPlay).toBe(true);
    expect(res.stats.constantEntries).toBeGreaterThanOrEqual(1);
    expect(res.stats.keywordEntries).toBe(1);
    expect(audit.errorCount).toBe(0);

    // 2. 可选本地真实老卡目录回归（通过环境变量 NARRAMEM_TEST_PNGS_DIR 指定）
    const extraDir = process.env.NARRAMEM_TEST_PNGS_DIR;
    if (extraDir) {
      const files = (await fs.readdir(extraDir).catch(() => [])).filter((f) => f.toLowerCase().endsWith('.png'));
      for (const f of files) {
        const buf = await fs.readFile(path.join(extraDir, f));
        const r = await importStPngToWorld(root, buf);
        const a = await auditWorldCard(r.worldDir, r.worldName);
        expect(a.errorCount).toBe(0);
      }
    }
  });
});
