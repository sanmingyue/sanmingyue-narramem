/**
 * 将叙忆目录式世界书反向打包为兼容 SillyTavern V2 (`chara`) + V3 (`ccv3`) 的标准 PNG 角色卡：
 * - 在原版酒馆里自带典藏封面、完整世界书条目、开场白与金色「叙忆」标签；
 * - 在 `extensions.narramem.files` 内无损封装全部多文件（含 `变量.md` 与自定义状态栏面板），
 *   分享给任何玩家放进酒馆卡库即可 100% 无损还原开玩！
 */
export declare function exportWorldToStPng(worldDir: string, worldName: string, coverPng?: Buffer): Promise<Buffer>;
//# sourceMappingURL=st-png-exporter.d.ts.map