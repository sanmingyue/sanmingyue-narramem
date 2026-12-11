import type { Router } from 'express';
export interface KernelRouteOptions {
    stRoot?: string;
    dataRoot?: string;
    pluginRoot?: string;
}
export declare function registerKernelRoutes(router: Router, opts?: KernelRouteOptions): void;
//# sourceMappingURL=kernel-routes.d.ts.map