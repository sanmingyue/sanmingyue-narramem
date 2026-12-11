import { type VarSchema } from '@narramem/vars-core';
export declare const VALID_CARD_TYPES: Set<string>;
export interface AuditIssue {
    level: 'error' | 'warning';
    file: string;
    code: string;
    message: string;
}
export interface WorldAuditReport {
    ok: boolean;
    worldName: string;
    errorCount: number;
    warningCount: number;
    summary: {
        totalCards: number;
        openings: number;
        hasVars: boolean;
        panels: number;
        pendingConvertCount: number;
    };
    issues: AuditIssue[];
}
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
export declare function checkCardFile(worldDir: string, relPath: string, content: string, knownSchema?: VarSchema | null): Promise<AuditIssue[]>;
/**
 * 全量世界书语义体检（`auditWorldCard`）：
 * 扫描卡目录全量文件、交叉校验变量树/条件/面板/开场白，并检查 `_待转化/` 遗留项。
 */
export declare function auditWorldCard(worldDir: string, worldName: string): Promise<WorldAuditReport>;
//# sourceMappingURL=card-auditor.d.ts.map