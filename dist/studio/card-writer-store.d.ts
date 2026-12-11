export declare const MAX_FILE_VERSIONS = 30;
export declare const MAX_WRITE_BYTES = 400000;
export interface WriteCardChatMsg {
    ts: string;
    role: 'user' | 'assistant';
    content: string;
    actions?: Array<{
        cmd: string;
        target: string;
        ok: boolean;
        detail: string;
    }>;
    changedFiles?: string[];
    turnId?: number;
}
export interface StudioFileChange {
    relPath: string;
    existedBefore: boolean;
    beforeContent: string;
    afterContent: string;
}
export interface StudioTurnUndoRecord {
    turnId: number;
    ts: string;
    changes: StudioFileChange[];
}
export declare function sha256Text(text: string): string;
/**
 * 严格写卡路径沙箱：
 * - 仅限当前卡目录内 `.md/.json/.html/.css/.js/.mjs`；
 * - 最多允许 2 层子目录（如 `面板脚本/index.js`）；
 * - 禁写 `..` 路径穿越与 `_原卡.json` / `_写卡历史` 系统内部目录（仅允许 `_卡片信息.json`）。
 */
export declare function resolveCardWritablePath(worldDir: string, relPath: string): {
    abs: string;
    normRel: string;
};
/**
 * 写卡事务会话上下文：维护单次对话内的「写前必读 SHA-256 哈希锁」与本轮修改快照（支持按轮撤改）。
 */
export declare class CardWriteSession {
    readonly worldDir: string;
    private readonly readHashes;
    readonly turnChanges: StudioFileChange[];
    constructor(worldDir: string);
    listFiles(): Promise<Array<{
        path: string;
        size: number;
        isPending: boolean;
    }>>;
    /**
     * 读取文件并登记当前 SHA-256 哈希（写前必读锁凭据）。
     */
    readFileForEdit(relPath: string): Promise<{
        path: string;
        content: string;
        hash: string;
    }>;
    /**
     * 写入或新建文件：
     * - 若文件已存在，必须先经 `readFileForEdit` 读取且磁盘内容哈希未变（防未读覆写与外部手改冲突）；
     * - 写入前将旧内容归档到 `_写卡历史/`（保留最近 30 份版本）。
     */
    writeFileGuarded(relPath: string, content: string, opts?: {
        skipReadLock?: boolean;
    }): Promise<{
        path: string;
        created: boolean;
    }>;
    replaceSnippetGuarded(relPath: string, target: string, replacement: string): Promise<string>;
    appendFileGuarded(relPath: string, addition: string): Promise<string>;
    deleteFileGuarded(relPath: string): Promise<string>;
    private archiveFileVersion;
}
export declare function studioChatLogPath(userNarramemRoot: string, worldName: string): string;
export declare function studioUndoLogPath(userNarramemRoot: string, worldName: string): string;
export declare function readStudioChatHistory(userNarramemRoot: string, worldName: string): Promise<WriteCardChatMsg[]>;
export declare function appendStudioChatMsg(userNarramemRoot: string, worldName: string, msg: WriteCardChatMsg): Promise<void>;
export declare function archiveAndClearStudioChat(userNarramemRoot: string, worldName: string): Promise<{
    archived: boolean;
}>;
export declare function recordStudioUndoTurn(userNarramemRoot: string, worldName: string, changes: StudioFileChange[]): Promise<number>;
/**
 * 撤回最近一次（或指定 turnId 之后的）写卡改动，100% 精准恢复文件原貌。
 */
export declare function undoStudioChanges(userNarramemRoot: string, worldName: string, worldDir: string, targetTurnId?: number): Promise<{
    undoneTurns: number;
    restoredFiles: string[];
}>;
//# sourceMappingURL=card-writer-store.d.ts.map