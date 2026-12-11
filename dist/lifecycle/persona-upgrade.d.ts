import type { AgentTarget } from '../gateway/types.js';
import type { StUserDirectories } from '../kernel/paths.js';
export declare const PERSONA_UPGRADE_MIN_TURNS = 6;
export declare const PERSONA_UPGRADE_MAX_PER_TURN = 2;
export interface PersonaCandidate {
    name: string;
    turns: number[];
}
/**
 * 统计每个 NPC 在 `timeline/` 中的出场轮次（按 `joined` 或 `characters` 计），筛选 ≥6 轮且尚未拥有四层 XML 人设的角色。
 */
export declare function findPersonaUpgradeCandidates(saveDir: string, userRole: string): Promise<PersonaCandidate[]>;
/**
 * 将模型产出的四层 XML 人设写回 `characters/{name}.md` 的 `## 人设` 节，未定项追加 `要你定.md`。
 */
export declare function applyPersonaUpgrade(saveDir: string, charName: string, rawOutput: string): Promise<{
    upgraded: boolean;
    questionsAdded: number;
}>;
export declare function maybeRunPersonaUpgrade(opts: {
    saveDir: string;
    userRole: string;
    force?: boolean;
    userDirs?: StUserDirectories;
    userNarramemRoot?: string;
    targetOverride?: Omit<AgentTarget, 'agentId'>;
    signal?: AbortSignal;
}): Promise<{
    ran: boolean;
    summary: string;
}>;
//# sourceMappingURL=persona-upgrade.d.ts.map