import { type Router } from 'express';
import { TypedEventBus } from '@narramem/shared';
export declare const info: {
    id: "narramem";
    name: "叙忆 (Narramem)";
    description: string;
};
export interface PluginRuntime {
    eventBus: TypedEventBus;
    disposeHooks: Array<() => void | Promise<void>>;
}
/**
 * SillyTavern Server Plugin 标准初始化入口。
 * 挂载路径由 ST plugin-loader.js 固定为 `/api/plugins/narramem`。
 */
export declare function init(router: Router): Promise<void>;
export declare function exit(): Promise<void>;
//# sourceMappingURL=index.d.ts.map