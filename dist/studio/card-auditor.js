import fs from 'node:fs/promises';
import path from 'node:path';
import { evalCondition, parseVarDecl } from '@narramem/vars-core';
import { splitFront } from '@narramem/world-core';
import { exists, readTextSafe } from '../kernel/storage-adapter.js';
import { resolveSafeWorldSubpath } from '../cards/card-doc-builder.js';
import { readCardMeta, scanWorldCardFiles } from '../world/world-service.js';
export const VALID_CARD_TYPES = new Set([
    '世界',
    '角色',
    '身份',
    '条目',
    '变量',
    '开场白',
    '推进',
    '场外',
    '规则',
    '设定',
]);
const LAZY_PLACEHOLDER_RE = /(?:其余不变|其余同上|此处省略|以下略去|\.\.\.\s*同上|保持原样不变)/;
/**
 * 单文件 8 类静态硬校验（直接复用 `@narramem/vars-core` 与 `@narramem/world-core` 解析器，绝不与运行时分叉）：
 * 1. 禁止偷懒占位符（「其余不变」等）；
 * 2. Frontmatter `---` 必须成对闭合；
 * 3. `type` 必须在合法类型集内；
 * 4. 单个文件严禁出现多个 `## 开局`；
 * 5. `变量.md` 声明解析合法性及 `面板:` 引用文件存在性；
 * 6. `当:` 条件语法校验与变量名引用检查；
 * 7. JSON 文件格式合法性检查；
 * 8. 开场白必须包含非空正文。
 */
export async function checkCardFile(worldDir, relPath, content, knownSchema) {
    const issues = [];
    const norm = relPath.replace(/\\/g, '/');
    // 1. 偷懒占位符硬拦截
    if (LAZY_PLACEHOLDER_RE.test(content)) {
        issues.push({
            level: 'error',
            file: norm,
            code: 'LAZY_PLACEHOLDER',
            message: '检测到偷懒省略占位符（「其余不变 / 此处省略」等），请写出完整内容或改用局部《改》指令',
        });
    }
    // JSON 合法性检查
    if (norm.endsWith('.json')) {
        try {
            JSON.parse(content);
        }
        catch (err) {
            issues.push({
                level: 'error',
                file: norm,
                code: 'INVALID_JSON',
                message: `JSON 语法错误：${err?.message || String(err)}`,
            });
        }
        return issues;
    }
    if (!norm.endsWith('.md'))
        return issues;
    // 2. Frontmatter 闭合检查
    const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
    if (lines[0]?.trim() === '---') {
        const closeIdx = lines.slice(1).findIndex((l) => l.trim() === '---');
        if (closeIdx < 0) {
            issues.push({
                level: 'error',
                file: norm,
                code: 'UNCLOSED_FRONTMATTER',
                message: 'Frontmatter 顶格 `---` 未闭合',
            });
            return issues;
        }
    }
    const { meta, body } = splitFront(content);
    // 3. type 校验
    const cardType = String(meta.type || '').trim();
    if (cardType && !VALID_CARD_TYPES.has(cardType)) {
        issues.push({
            level: 'error',
            file: norm,
            code: 'INVALID_TYPE',
            message: `非法卡片 type：「${cardType}」，合法值：${[...VALID_CARD_TYPES].join('/')}`,
        });
    }
    // 4. 严禁双 ## 开局
    const openingHeads = body.match(/^##\s+开局\s*$/gm) || [];
    if (openingHeads.length > 1) {
        issues.push({
            level: 'error',
            file: norm,
            code: 'DUPLICATE_OPENING_BLOCK',
            message: `文件内出现 ${openingHeads.length} 个「## 开局」，每个文件最多只能有 1 个`,
        });
    }
    // 5. 变量声明文件深度检查
    if (cardType === '变量') {
        try {
            const schema = parseVarDecl(content);
            if (Object.keys(schema.fieldMap).length === 0) {
                issues.push({
                    level: 'warning',
                    file: norm,
                    code: 'EMPTY_VAR_SCHEMA',
                    message: '变量声明文件中未解析出任何字段，请检查是否缺少 `## 分组` 或 `- 字段名: 类型` 格式',
                });
            }
            for (const p of schema.panels) {
                for (const [label, fp] of [
                    ['界面', p.htmlFile],
                    ['样式', p.cssFile],
                    ['脚本', p.jsFile],
                ]) {
                    if (!fp)
                        continue;
                    const resolved = resolveSafeWorldSubpath(worldDir, fp);
                    if (!resolved || !(await exists(resolved))) {
                        issues.push({
                            level: 'warning',
                            file: norm,
                            code: 'MISSING_PANEL_FILE',
                            message: `面板「${p.name}」引用的${label}文件不存在：${fp}`,
                        });
                    }
                }
            }
        }
        catch (err) {
            issues.push({
                level: 'error',
                file: norm,
                code: 'VAR_SCHEMA_ERROR',
                message: `变量声明解析失败：${err?.message || String(err)}`,
            });
        }
    }
    // 6. 条件触发 `当:` 检查
    const whenRaw = meta['当'] ?? meta.when;
    if (whenRaw) {
        const conds = Array.isArray(whenRaw) ? whenRaw.map(String) : [String(whenRaw)];
        for (const expr of conds) {
            if (!expr.trim())
                continue;
            if (knownSchema) {
                const rootName = expr.trim().split(/[\s.=!<>~]+/)[0] || '';
                if (rootName && !(rootName in knownSchema.fieldMap) && !['在场', '轮', '天', '时间'].includes(rootName)) {
                    issues.push({
                        level: 'warning',
                        file: norm,
                        code: 'UNKNOWN_COND_VAR',
                        message: `触发条件「${expr}」引用了未在 变量.md 中声明的根变量「${rootName}」`,
                    });
                }
            }
            try {
                evalCondition(expr, {});
            }
            catch (err) {
                issues.push({
                    level: 'error',
                    file: norm,
                    code: 'INVALID_CONDITION',
                    message: `条件表达式「${expr}」语法错误：${err?.message || String(err)}`,
                });
            }
        }
    }
    // 7. 开场白非空检查
    if (norm.startsWith('开场白_') || cardType === '开场白') {
        const staticPart = body.split(/^##\s+开局\s*$/m)[0]?.trim() || '';
        if (!staticPart) {
            issues.push({
                level: 'error',
                file: norm,
                code: 'EMPTY_OPENING_BODY',
                message: '开场白缺少开场正文内容',
            });
        }
    }
    // 8. 死条目预警：非 always、非角色/世界/开场白/变量/推进/场外，却既没 tags 也没 当:
    if (cardType === '条目' &&
        String(meta.always || '').toLowerCase() !== 'true' &&
        !(Array.isArray(meta.tags) && meta.tags.length > 0) &&
        !whenRaw) {
        issues.push({
            level: 'warning',
            file: norm,
            code: 'DEAD_ENTRY',
            message: '此条目既非 always 常驻，又缺少 tags 关键词与「当:」条件，游玩时将永远无法被触发（死条目）',
        });
    }
    return issues;
}
/**
 * 全量世界书语义体检（`auditWorldCard`）：
 * 扫描卡目录全量文件、交叉校验变量树/条件/面板/开场白，并检查 `_待转化/` 遗留项。
 */
export async function auditWorldCard(worldDir, worldName) {
    const issues = [];
    const cards = await scanWorldCardFiles(worldDir);
    const metaJson = await readCardMeta(worldDir);
    let schema = null;
    const varCard = cards.find((c) => c.type === '变量');
    if (varCard) {
        try {
            const raw = await readTextSafe(path.join(worldDir, varCard.relPath));
            schema = parseVarDecl(raw);
        }
        catch {
            // will be captured in checkCardFile
        }
    }
    let openings = 0;
    for (const c of cards) {
        const raw = await readTextSafe(path.join(worldDir, c.relPath));
        const fileIssues = await checkCardFile(worldDir, c.relPath, raw, schema);
        issues.push(...fileIssues);
        if (c.stem.startsWith('开场白_') || c.type === '开场白')
            openings += 1;
    }
    if (openings === 0) {
        issues.push({
            level: 'warning',
            file: '_卡片信息.json',
            code: 'NO_OPENING',
            message: '尚未编写任何开场白文件（命名如 `开场白_01.md`），零 Token 开局将没有首轮开场正文',
        });
    }
    // 校验 _卡片信息.json 正则合法性
    for (const style of metaJson['正文样式'] || []) {
        if (!style?.['认'])
            continue;
        try {
            new RegExp(style['认'], 'gim');
        }
        catch (err) {
            issues.push({
                level: 'error',
                file: '_卡片信息.json',
                code: 'INVALID_BODY_STYLE_REGEX',
                message: `正文样式正则「${style['认']}」无效：${err?.message || String(err)}`,
            });
        }
    }
    // 检查 `_待转化/` 残留数量
    let pendingConvertCount = 0;
    const pendingDir = path.join(worldDir, '_待转化');
    if (await exists(pendingDir)) {
        const items = await fs.readdir(pendingDir);
        pendingConvertCount = items.length;
        if (pendingConvertCount > 0) {
            issues.push({
                level: 'warning',
                file: '_待转化/',
                code: 'PENDING_LEGACY_ITEMS',
                message: `还有 ${pendingConvertCount} 份从旧 ST PNG 拆出的 EJS/MVU/状态栏/脚本待转化为叙忆原生格式`,
            });
        }
    }
    const errorCount = issues.filter((i) => i.level === 'error').length;
    const warningCount = issues.filter((i) => i.level === 'warning').length;
    return {
        ok: errorCount === 0,
        worldName,
        errorCount,
        warningCount,
        summary: {
            totalCards: cards.length,
            openings,
            hasVars: Boolean(schema),
            panels: schema?.panels.length || 0,
            pendingConvertCount,
        },
        issues,
    };
}
//# sourceMappingURL=card-auditor.js.map