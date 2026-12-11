import type { PromptMessage } from '@narramem/prompt-core';
import type { NarramemUserScript } from './extensions-store.js';
export interface OutboundScriptContext {
    messages: PromptMessage[];
    model: string;
    presetName: string;
    user: string;
    char: string;
    tier: number;
    vars: Record<string, unknown>;
    sampling: Record<string, unknown>;
}
export interface OutboundScriptRunResult {
    messages: PromptMessage[];
    stop?: string[];
    appliedScripts: string[];
    errors: Array<{
        name: string;
        error: string;
    }>;
}
export declare function runOutboundMessageScripts(scripts: NarramemUserScript[], ctx: OutboundScriptContext, timeoutMs?: number): OutboundScriptRunResult;
//# sourceMappingURL=outbound-script-runner.d.ts.map