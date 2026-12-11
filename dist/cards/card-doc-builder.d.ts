import type { PanelDecl } from '@narramem/vars-core';
export declare const CARD_FILE_MAX_BYTES = 400000;
export declare const INLINE_ASSET_SINGLE_MAX: number;
export declare const INLINE_ASSET_TOTAL_MAX: number;
export declare function guessMime(filePath: string): string;
export declare function resolveSafeWorldSubpath(worldDir: string, relPath: string): string | null;
/**
 * 扫描面板源码中的 `{素材/xxx.png}` 占位符并静态内联为 data URI：
 * - 单图上限 2MB、单文档总计上限 4MB；
 * - 缺图或越界统一替换为 1×1 透明 GIF，确保不报裂图错。
 */
export declare function inlineAssetPlaceholders(worldDir: string, text: string): Promise<string>;
/**
 * 将相对导入路径（如 `./foo.js`、`../bar`）归一化为 bare specifier `@nm/<rel>`，
 * 避免 `<iframe sandbox="allow-scripts" srcdoc>` 下 `about:srcdoc` 非层级 base URL 拒绝 `./` 相对模块解析。
 */
export declare function rewriteRelativeImports(code: string, currentModulePath: string, knownModules: ReadonlySet<string>): string;
/**
 * 构建多文件 ESM Blob importmap 脚本块：
 * 关键铁律：将 JSON 中的 `<` 全部转义为 `\u003c`，彻底杜绝源码内 `<!--` 或 `</script>` 触发 HTML 13.2.5.4 截断！
 */
export declare function buildEsmBundleScript(modules: Record<string, string>, entryName: string): string;
export interface BuiltCardDoc {
    html: string;
    panelName: string;
    spot: string;
    index: number;
}
/**
 * 1:1 移植服务端单文档装配器（`card_doc`）：
 * 拼接基础样式 + 卡样式 + `__行表` 报错行号反查 + 纯血 `bridge.js` + `{素材}` 内联 + 单文件或目录 ESM 脚本。
 */
export declare function buildCardDocument(worldDir: string, panel: PanelDecl, index: number): Promise<BuiltCardDoc>;
//# sourceMappingURL=card-doc-builder.d.ts.map