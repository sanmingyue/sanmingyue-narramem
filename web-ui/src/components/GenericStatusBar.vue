<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import NmIcon from './NmIcon.vue';

export interface GenericVarField {
  name: string;
  type: string;
  style?: string;
  unit?: string;
  color?: string;
  min?: number | null;
  max?: number | null;
  viewers?: string[];
  children?: GenericVarField[];
  element?: GenericVarField;
  sortRule?: string;
  onlyShow?: string;
  tableFields?: GenericVarField[];
}

export interface GenericVarGroup {
  name: string;
  fields: GenericVarField[];
}

export interface GenericVarSchema {
  groups: GenericVarGroup[];
  rules: Record<string, string>;
  panels?: unknown[];
}

const props = defineProps<{
  schema: GenericVarSchema | null;
  values: Record<string, unknown>;
  compact?: boolean;
}>();

const VCOLOR: Record<string, string> = {
  紫: '#8b6fc9',
  蓝: '#5b8fc9',
  青: '#56a8a8',
  绿: '#6fa86f',
  红: '#c9685a',
  金: '#c9a227',
  橙: '#c98a4a',
  粉: '#c97f9b',
  灰: '#7a7570',
};

const isMobileDefaultCollapsed = () => {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 960 && props.schema?.rules?.['手机'] === '收起';
};

const expanded = ref(!isMobileDefaultCollapsed());

watch(
  () => props.schema,
  () => {
    if (props.schema?.rules?.['位置'] === '抽屉' || isMobileDefaultCollapsed()) {
      expanded.value = false;
    } else {
      expanded.value = true;
    }
  },
);

const visibleGroups = computed(() => {
  if (!props.schema?.groups?.length) return [];
  return props.schema.groups
    .map((g) => ({
      name: g.name,
      fields: (g.fields || []).filter((f) => {
        if (f.style === '隐藏' || f.style === '暗') return false;
        if (Array.isArray(f.viewers) && f.viewers.length > 0 && !f.viewers.includes('面板')) return false;
        return true;
      }),
    }))
    .filter((g) => g.fields.length > 0);
});

const titleText = computed(() => {
  const names = visibleGroups.value.map((g) => g.name).filter(Boolean);
  return names.length > 0 ? names.join(' · ') : '当前状态';
});

function colorOf(c?: string): string {
  return (c && VCOLOR[c]) || 'var(--accent)';
}

function effectiveStyle(f: GenericVarField): string {
  if (f.style) return f.style;
  if (f.type === '开关' || f.type === '名单' || f.type === '表格') return '标签';
  return '数字';
}

function barPercent(f: GenericVarField, val: unknown): number {
  const lo = f.min ?? 0;
  const hi = f.max ?? 100;
  const num = Number(val ?? 0);
  if (!Number.isFinite(num) || hi <= lo) return 0;
  return Math.max(0, Math.min(100, ((num - lo) / (hi - lo)) * 100));
}

function formatLeaf(f: GenericVarField | undefined, v: unknown): string {
  if (v === true) return '开';
  if (v === false) return '关';
  if (Array.isArray(v)) return f?.type === '名单' ? v.join('、') || '空' : `${v.length} 条`;
  if (v && typeof v === 'object') return `${Object.keys(v).length} 项`;
  if (v === null || v === undefined || v === '') return '空';
  return `${v}${f?.unit || ''}`;
}

function getTreeEntries(f: GenericVarField, raw: unknown): Array<{ key: string; val: unknown }> {
  let rows: Array<{ key: string; val: unknown }> = [];
  if (f.type === '册' && raw && typeof raw === 'object' && !Array.isArray(raw)) {
    rows = Object.entries(raw as Record<string, unknown>).map(([key, val]) => ({ key, val }));
  } else if (f.type === '列表' && Array.isArray(raw)) {
    rows = raw.map((val, idx) => ({
      key: val && typeof val === 'object' && '名' in (val as any) ? String((val as any).名) : `#${idx + 1}`,
      val,
    }));
  }

  if (f.onlyShow) {
    const [k, expected] = f.onlyShow.split('=').map((s) => s.trim());
    if (k && expected !== undefined) {
      rows = rows.filter((r) => r.val && typeof r.val === 'object' && String((r.val as any)[k] ?? '') === expected);
    }
  }
  if (f.sortRule) {
    const [sortKey, dir] = f.sortRule.trim().split(/\s+/);
    if (sortKey) {
      rows = [...rows].sort((a, b) => {
        const av = a.val && typeof a.val === 'object' ? (a.val as any)[sortKey] : a.val;
        const bv = b.val && typeof b.val === 'object' ? (b.val as any)[sortKey] : b.val;
        const na = Number(av);
        const nb = Number(bv);
        const cmp = !Number.isNaN(na) && !Number.isNaN(nb) ? na - nb : String(av ?? '').localeCompare(String(bv ?? ''));
        return dir === '降' ? -cmp : cmp;
      });
    }
  }
  return rows;
}
</script>

<template>
  <section v-if="visibleGroups.length > 0" data-testid="generic-status-bar" class="nm-vars">
    <button
      type="button"
      class="w-full px-3.5 py-2.5 flex items-center justify-between text-xs cursor-pointer transition"
      style="background: var(--bg-soft); border-bottom: 1px solid var(--border)"
      @click="expanded = !expanded"
    >
      <span class="font-semibold flex items-center gap-2" style="color: var(--accent)">
        <span class="inline-block w-1.5 h-1.5 rounded-full" style="background: var(--accent)"></span>
        <span>{{ titleText }}</span>
      </span>
      <span class="inline-flex items-center gap-1" style="color: var(--fg-muted)">
        <span>{{ expanded ? '收起' : '展开' }}</span>
        <NmIcon :name="expanded ? 'chevron-up' : 'chevron-down'" :size="13" />
      </span>
    </button>

    <div v-if="expanded" :class="compact ? 'p-2.5 space-y-3' : 'p-3.5 space-y-3.5'">
      <div v-for="g in visibleGroups" :key="g.name" class="space-y-2">
        <div v-if="visibleGroups.length > 1" class="text-[11px] font-semibold tracking-wider uppercase" style="color: var(--fg-muted)">
          {{ g.name }}
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <template v-for="f in g.fields" :key="f.name">
            <!-- 进度条（样式：条） -->
            <div
              v-if="effectiveStyle(f) === '条' && f.type === '数字'"
              class="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg border text-xs"
              style="background: var(--bg-soft); border-color: var(--border)"
            >
              <span class="shrink-0" style="color: var(--fg-muted)">{{ f.name }}</span>
              <div class="nm-vrail">
                <div class="nm-vfill" :style="{ width: `${barPercent(f, values[f.name])}%`, background: colorOf(f.color) }"></div>
              </div>
              <span class="shrink-0 font-mono font-medium">{{ values[f.name] ?? 0 }}{{ f.unit || '' }}</span>
            </div>

            <!-- 开关 / 名单 / 表格 -->
            <div
              v-else-if="f.type === '开关' || f.type === '名单' || f.type === '表格'"
              :class="f.type === '开关' ? '' : 'sm:col-span-2'"
              class="px-2.5 py-1.5 rounded-lg border text-xs space-y-1.5"
              style="background: var(--bg-soft); border-color: var(--border)"
            >
              <div class="flex items-center justify-between gap-2">
                <span style="color: var(--fg-muted)">{{ f.name }}</span>
                <span
                  v-if="f.type === '开关'"
                  class="px-2 py-0.5 rounded-full text-[11px] border"
                  :style="values[f.name] ? `border-color: ${colorOf(f.color)}; color: ${colorOf(f.color)}` : 'border-color: var(--border); color: var(--fg-muted)'"
                >
                  {{ values[f.name] ? '开' : '关' }}
                </span>
              </div>

              <div v-if="f.type === '名单'" class="flex flex-wrap gap-1.5">
                <span
                  v-for="(item, idx) in (Array.isArray(values[f.name]) ? values[f.name] : [])"
                  :key="idx"
                  class="px-2 py-0.5 rounded-md border text-[11px]"
                  style="background: var(--bg-elev); border-color: var(--border)"
                >
                  {{ item }}
                </span>
                <span v-if="!Array.isArray(values[f.name]) || (values[f.name] as any[]).length === 0" class="opacity-50">空</span>
              </div>

              <div v-if="f.type === '表格'" class="space-y-1">
                <div
                  v-for="(row, ridx) in (Array.isArray(values[f.name]) ? values[f.name] : [])"
                  :key="ridx"
                  class="flex flex-wrap gap-2 text-[11px] px-2 py-1 rounded"
                  style="background: var(--bg-elev)"
                >
                  <span class="font-semibold" style="color: var(--accent)">{{ (row as any).名 ?? `#${ridx + 1}` }}</span>
                  <span v-for="(val, k) in (row as Record<string, unknown>)" :key="k">
                    <template v-if="k !== '名'">{{ k }}: {{ formatLeaf(undefined, val) }}</template>
                  </span>
                </div>
              </div>
            </div>

            <!-- 嵌套容器：记录 / 列表 / 册 -->
            <div
              v-else-if="f.type === '记录' || f.type === '列表' || f.type === '册'"
              class="sm:col-span-2 px-2.5 py-2 rounded-lg border text-xs space-y-1.5"
              style="background: var(--bg-soft); border-color: var(--border)"
            >
              <div class="font-medium" style="color: var(--fg-muted)">{{ f.name }}</div>
              <div v-if="f.type === '记录'" class="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
                <span v-for="sub in (f.children || [])" :key="sub.name">
                  <span style="color: var(--fg-muted)">{{ sub.name }}：</span>
                  <b>{{ formatLeaf(sub, (values[f.name] as any)?.[sub.name]) }}</b>
                </span>
              </div>
              <div v-else class="space-y-1">
                <div
                  v-for="entry in getTreeEntries(f, values[f.name])"
                  :key="entry.key"
                  class="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-2 py-1 rounded text-[11px]"
                  style="background: var(--bg-elev)"
                >
                  <span class="font-semibold" style="color: var(--accent)">{{ entry.key }}</span>
                  <template v-if="entry.val && typeof entry.val === 'object' && !Array.isArray(entry.val)">
                    <span v-for="(subVal, subKey) in (entry.val as Record<string, unknown>)" :key="subKey">
                      <template v-if="subKey !== '名'">
                        <span style="color: var(--fg-muted)">{{ subKey }} </span>
                        <span>{{ formatLeaf(f.element?.children?.find((c) => c.name === subKey), subVal) }}</span>
                      </template>
                    </span>
                  </template>
                  <span v-else>{{ formatLeaf(f.element, entry.val) }}</span>
                </div>
                <div v-if="getTreeEntries(f, values[f.name]).length === 0" class="text-[11px] opacity-50">空</div>
              </div>
            </div>

            <!-- 普通数字 / 文字 / 标签 -->
            <div
              v-else
              class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs"
              style="background: var(--bg-soft); border-color: var(--border)"
            >
              <span style="color: var(--fg-muted)">{{ f.name }}</span>
              <span
                class="font-mono font-medium"
                :style="f.color ? { color: colorOf(f.color) } : undefined"
              >
                {{ formatLeaf(f, values[f.name]) }}
              </span>
            </div>
          </template>
        </div>
      </div>
    </div>
  </section>
</template>
