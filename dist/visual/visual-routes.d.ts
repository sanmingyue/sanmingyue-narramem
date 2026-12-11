import type { Router } from 'express';
import { type VisualQueue } from './illus-director.js';
import { type ImageBackendAdapter } from './image-gateway.js';
export declare function registerVisualRoutes(router: Router, visualQueue: VisualQueue, opts?: {
    dataRoot?: string;
    stRoot?: string;
    backend?: ImageBackendAdapter;
}): void;
//# sourceMappingURL=visual-routes.d.ts.map