import { type Express, type Request } from 'express';
export interface TakeoverMiddlewareOptions {
    webDistDir?: string;
    stPublicDir?: string;
    dataRoot?: string;
    shouldRedirectToLogin?: (req: Request) => boolean;
}
/**
 * 供单针锚点调用的 Express 根路径接管挂载器：
 * - 挂载 /narramem-assets 静态资源；
 * - 永久挂载 /classic 逃生舱直达原版 ST index.html；
 * - 拦截 GET / ：若接管开启且不含 ?native=1 / ?classic=1 且前端产物存在，返回叙忆纯净 SPA，否则 next() 放行原版 ST。
 */
export declare function attachNarramemTakeover(app: Express, opts?: TakeoverMiddlewareOptions): void;
//# sourceMappingURL=takeover-middleware.d.ts.map