export const SCALAR_TYPES = ['数字', '文字', '开关', '名单', '引用'] as const;
export const CONTAINER_TYPES = ['记录', '列表', '册'] as const;
export const VAR_TYPES = ['数字', '文字', '开关', '名单', '引用', '表格', '记录', '列表', '册'] as const;
export const VAR_STYLES = ['', '数字', '条', '标签', '隐藏', '暗'] as const;
export const VIEWER_ROLES = ['写手', '叙忆', '面板'] as const;
export const PANEL_SPOTS = ['正文尾', '抽屉', '整屏', '悬浮'] as const;

export type ScalarType = (typeof SCALAR_TYPES)[number];
export type ContainerType = (typeof CONTAINER_TYPES)[number];
export type VarType = (typeof VAR_TYPES)[number];
export type VarStyle = (typeof VAR_STYLES)[number];
export type ViewerRole = (typeof VIEWER_ROLES)[number];
export type PanelSpot = (typeof PANEL_SPOTS)[number];

export interface VarField {
  name: string;
  rawName: string;
  type: VarType;
  readonly: boolean;
  style: VarStyle;
  viewers: ViewerRole[];
  unit: string;
  color: string;
  min: number | null;
  max: number | null;
  defaultValue: unknown;
  enumValues: string[];
  catalogPath: string;
  fromScene: string;
  formula: string;
  refTarget: string;
  rowLabel: string;
  children: VarField[];
  element?: VarField;
  elementType?: string;
  detailRule: string;
  summaryFields: string[];
  sortRule: string;
  onlyShow: string;
  maxItems: number;
  tableFields: VarField[];
}

export interface VarGroup {
  name: string;
  when: string[];
  fields: VarField[];
}

export interface PanelDecl {
  name: string;
  spot: PanelSpot;
  height: number;
  htmlFile: string;
  cssFile: string;
  jsFile: string;
}

export interface VarSchema {
  groups: VarGroup[];
  rules: Record<string, string>;
  panels: PanelDecl[];
  fieldMap: Record<string, VarField>;
}

export type VarState = Record<string, unknown>;

export interface SceneMeta {
  day?: number;
  date?: string;
  weekday?: string;
  time?: string;
  start?: string;
  location?: string;
  月日?: string;
  [key: string]: unknown;
}

export interface VarChange {
  path: string;
  before: unknown;
  after: unknown;
  reason?: string;
}

export type VarOp =
  | { 做: '设'; 路: string; 值: unknown }
  | { 做: '加'; 路: string; 值: number }
  | { 做: '增'; 路: string; 键?: string | null; 值?: unknown }
  | { 做: '删'; 路: string; 键: string };

export interface BodyStyleRule {
  认: string;
  藏?: boolean;
  改?: Record<string, unknown>;
  画?:
    | string
    | {
        样式: '气泡' | '标记';
        名?: string;
        标?: string;
        话?: string;
        头像?: string;
      };
}

export interface WriterReminderRule {
  当?: string | string[];
  话: string;
}

export interface SignalHit {
  line: string;
  groups: string[];
}
