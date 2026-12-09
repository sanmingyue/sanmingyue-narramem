export const PLUGIN_ID = 'narramem' as const;
export const PLUGIN_DISPLAY_NAME = '叙忆 (Narramem)' as const;
export const PLUGIN_VERSION = '0.1.0' as const;

export const AGENT_IDS = [
  'writer',
  'lens',
  'state',
  'design',
  'illus',
  'persona',
  'compact',
  'tidy',
  'dream',
  'advance',
  'offwriter',
  'cardbg',
  'ask',
  'write_card',
] as const;

export type AgentId = (typeof AGENT_IDS)[number];

export const FOLLOW_STATE_AGENTS: ReadonlySet<AgentId> = new Set<AgentId>([
  'design',
  'illus',
  'persona',
  'compact',
  'tidy',
  'dream',
  'advance',
  'cardbg',
]);

export type ErrorCode =
  | 'INVALID_INPUT'
  | 'PATH_FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'CHANNEL_ERROR'
  | 'TAKEOVER_ANCHOR_NOT_FOUND'
  | 'TAKEOVER_HASH_MISMATCH'
  | 'INTERNAL_ERROR';

export class NarramemError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly detail?: unknown;

  constructor(code: ErrorCode, message: string, status = 400, detail?: unknown) {
    super(message);
    this.name = 'NarramemError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }

  toResponse(): ApiErrorResponse {
    return {
      ok: false,
      code: this.code,
      message: this.message,
      ...(this.detail !== undefined ? { detail: this.detail } : {}),
    };
  }
}

export interface ApiErrorResponse {
  ok: false;
  code: ErrorCode;
  message: string;
  detail?: unknown;
}

export type StreamEvent =
  | { seq: number; type: 'start'; turn?: number; model: string; source: string; tier?: number; redo?: boolean }
  | { seq: number; type: 'phase'; text: string }
  | { seq: number; type: 'think'; text: string }
  | { seq: number; type: 'tool'; name: string; label: string; target?: string }
  | { seq: number; type: 'delta'; text: string }
  | { seq: number; type: 'say'; text: string }
  | { seq: number; type: 'action'; step: number; action: Record<string, unknown> }
  | { seq: number; type: 'done'; payload: Record<string, unknown> }
  | { seq: number; type: 'error'; message: string; code?: string }
  | { seq: number; type: 'ping'; ts: number };
