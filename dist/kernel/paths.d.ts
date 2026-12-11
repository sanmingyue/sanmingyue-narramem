export interface StUserDirectories {
    root: string;
    [key: string]: string;
}
export interface StRequestLike {
    user?: {
        profile?: {
            handle?: string;
            name?: string;
        };
        directories?: StUserDirectories;
    };
}
/**
 * 强校验 target 位于 root 目录内（拦截任何 ../ 路径穿越与盘符逃逸）。
 */
export declare function assertInsideRoot(rootDir: string, targetPath: string): string;
export declare function safeJoin(rootDir: string, ...segments: string[]): string;
export declare function getDataRoot(overrideDataRoot?: string): string;
export declare function getGlobalKernelRoot(overrideDataRoot?: string): string;
export declare function getUserHandle(req: StRequestLike): string;
export declare function getUserNarramemRoot(req: StRequestLike, overrideDataRoot?: string): string;
export declare function sanitizeSegment(name: string, maxLen?: number): string;
//# sourceMappingURL=paths.d.ts.map