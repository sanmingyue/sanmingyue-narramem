/**
 * 叙忆（Narramem）插件版完整写卡教程库（100% 脱敏、已彻底适配内置真/伪 Agent 直写工具流）。
 * 原创记忆与写卡方法论作者：三明月 (sanmingyue)。
 * 严禁包含任何本地私有脚本、中转密钥或私人角色信息。
 */
export interface GuideDoc {
    id: string;
    title: string;
    summary: string;
    content: string;
}
export declare const BUILTIN_GUIDES: GuideDoc[];
export declare function getGuideByName(name: string): GuideDoc | undefined;
//# sourceMappingURL=guides.d.ts.map