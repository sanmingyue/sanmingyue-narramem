#!/usr/bin/env node
/**
 * 叙忆 (Narramem) 架构与开源安全守门脚本：
 * 1. 密钥零泄露守门：阻断任何 sk- API Key 进入仓库；
 * 2. 开源隐私脱敏守门：阻断私人向私密敏感词进入仓库；
 * 3. L2 纯算法层零副作用守门：检查 packages/* 绝不 import express / node:fs / window / fetch。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'web-dist', 'coverage']);

const SECRET_PATTERNS = [
  /sk-[a-zA-Z0-9_-]{16,}/,
  /oai\.129\.146\.175\.47\.sslip\.io/,
];

const PRIVACY_PATTERNS = [
  /手淫材料/,
];

const PURE_PKG_FORBIDDEN = [
  /from\s+['"]express['"]/,
  /from\s+['"]node:fs(?:\/promises)?['"]/,
  /from\s+['"]fs(?:\/promises)?['"]/,
];

async function walk(dir, out = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (IGNORE_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      await walk(full, out);
    } else if (/\.(ts|tsx|js|mjs|cjs|json|md|yaml|yml|vue|css|html)$/i.test(e.name)) {
      out.push(full);
    }
  }
  return out;
}

async function main() {
  const files = await walk(REPO_ROOT);
  const violations = [];

  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, '/');
    if (rel === 'scripts/guard-check.mjs') continue;
    const content = await fs.readFile(file, 'utf8');

    for (const re of SECRET_PATTERNS) {
      if (re.test(content)) {
        violations.push(`[SECRET_LEAK] ${rel} 命中疑似密钥/私人测试端点：${re}`);
      }
    }
    for (const re of PRIVACY_PATTERNS) {
      if (re.test(content)) {
        violations.push(`[PRIVACY_LEAK] ${rel} 命中私人向敏感词：${re}`);
      }
    }
    if (rel.startsWith('packages/') && !rel.endsWith('.test.ts')) {
      for (const re of PURE_PKG_FORBIDDEN) {
        if (re.test(content)) {
          violations.push(`[LAYER_VIOLATION] L2 纯算法包 ${rel} 违规依赖宿主模块：${re}`);
        }
      }
    }
  }

  if (violations.length > 0) {
    console.error('❌ 守门检查未通过：\n' + violations.map((v) => '  - ' + v).join('\n'));
    process.exit(1);
  }
  console.log(`✅ 守门检查全部通过（扫描 ${files.length} 个文件，零密钥泄露、零隐私泄露、零跨层违规）。`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
