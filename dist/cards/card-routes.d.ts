import type { Router } from 'express';
export declare const CARD_STORE_FILE = "\u5361\u5B58.json";
export declare const CARD_STORE_MAX_BYTES: number;
export declare const FAV_FILE = "\u6536\u85CF.json";
export interface FavItem {
    id: string;
    turn: number;
    text: string;
    note?: string;
    createdAt: string;
}
/**
 * 1:1 移植分格防互盖 `卡存.json`：格式为 `{"块": {"面板A": {...}, "面板B": {...}}}`。
 * 每块面板只读写自己那一格，并由 KeyedMutex 串行保护，彻底消除多面板并发覆盖丢数据。
 */
export declare function readPanelStoreSlot(saveDir: string, panelName: string): Promise<Record<string, unknown>>;
export declare function writePanelStoreSlot(saveDir: string, panelName: string, data: Record<string, unknown>): Promise<Record<string, unknown>>;
export declare function registerCardRoutes(router: Router, opts?: {
    dataRoot?: string;
}): void;
//# sourceMappingURL=card-routes.d.ts.map