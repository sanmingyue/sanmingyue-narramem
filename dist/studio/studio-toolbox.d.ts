import { type StUserDirectories } from '../kernel/paths.js';
import { CardWriteSession } from './card-writer-store.js';
export interface StagedProposal {
    path: string;
    beforeContent: string;
    newContent: string;
    isNew: boolean;
    isDelete?: boolean;
    issues: Array<{
        severity: string;
        message: string;
    }>;
}
export interface StudioActionRecord {
    id: string;
    cmd: string;
    target: string;
    ok: boolean;
    detail: string;
    file?: string;
}
export type StudioStreamEvent = {
    type: 'phase';
    text: string;
} | {
    type: 'action';
    cmd: string;
    target: string;
    ok: boolean;
    detail: string;
    file?: string;
} | {
    type: 'file_changed';
    path: string;
    deleted?: boolean;
    pending?: boolean;
} | {
    type: 'card_created';
    worldName: string;
    summary: string;
} | {
    type: 'proposals';
    items: StagedProposal[];
} | {
    type: 'reply';
    text: string;
} | {
    type: 'done';
    reply: string;
    worldName: string;
    changedFiles: string[];
    proposals: StagedProposal[];
    turnId: number;
    audit: unknown;
    stSynced?: boolean;
    stFileName?: string;
    mode: 'agent' | 'pseudo';
} | {
    type: 'error';
    message: string;
};
export declare class StudioToolbox {
    readonly userNarramemRoot: string;
    readonly confirmBeforeWrite: boolean;
    readonly userDirs?: StUserDirectories | undefined;
    worldName: string;
    private session;
    readonly staged: Map<string, StagedProposal>;
    readonly virtualHashes: Map<string, string>;
    readonly changedFiles: string[];
    readonly actions: StudioActionRecord[];
    private createdWorldName;
    constructor(userNarramemRoot: string, initialWorldName: string, confirmBeforeWrite: boolean, userDirs?: StUserDirectories | undefined);
    get worldDir(): string;
    get hasWorld(): boolean;
    get newlyCreatedWorld(): string;
    getSession(): CardWriteSession | null;
    private ensureWorldReady;
    private recordChanged;
    private readVirtualContent;
    createCard(rawName: string, summary?: string): Promise<{
        ok: boolean;
        worldName?: string;
        message: string;
    }>;
    readGuide(name: string): {
        ok: boolean;
        title?: string;
        message: string;
    };
    listFiles(): Promise<{
        ok: boolean;
        message: string;
        count: number;
    }>;
    readFile(relPath: string, offset?: number, limit?: number): Promise<{
        ok: boolean;
        path?: string;
        message: string;
    }>;
    searchFiles(query: string): Promise<{
        ok: boolean;
        hits: number;
        message: string;
    }>;
    /**
     * 精准读取旧 ST 导入的 `_原卡.json`：
     * - 不传 query 返回结构摘要（原卡名、角色主字段、世界书条目标题列表与 MVU/EJS/正则特征），避免几 MB 撑爆上下文；
     * - 传入 query 按条目标题、主字段名或全文关键词精准抠出对应原文段落。
     */
    readLegacyCard(query?: string): Promise<{
        ok: boolean;
        message: string;
    }>;
    writeFile(relPath: string, content: string, opts?: {
        skipReadLock?: boolean;
    }): Promise<{
        ok: boolean;
        path?: string;
        message: string;
        pending?: boolean;
    }>;
    editFile(relPath: string, pairs: Array<{
        oldText: string;
        newText: string;
    }>): Promise<{
        ok: boolean;
        path?: string;
        message: string;
        pending?: boolean;
    }>;
    appendFile(relPath: string, addition: string): Promise<{
        ok: boolean;
        path?: string;
        message: string;
        pending?: boolean;
    }>;
    deleteFile(relPath: string): Promise<{
        ok: boolean;
        path?: string;
        message: string;
        pending?: boolean;
    }>;
    updateCardMeta(summary: string, tags?: string[]): Promise<{
        ok: boolean;
        message: string;
    }>;
    runAudit(): Promise<{
        ok: boolean;
        errorCount: number;
        warningCount: number;
        report: any;
        message: string;
    }>;
    syncToStLibrary(): Promise<{
        synced: boolean;
        fileName: string;
        reason?: string;
    }>;
    getStagedProposals(): StagedProposal[];
    /** 构建给模型看的当前世界书目录与常驻设定上下文 */
    buildContextSnapshot(watchingFile?: string, selectedText?: string): Promise<string>;
}
//# sourceMappingURL=studio-toolbox.d.ts.map