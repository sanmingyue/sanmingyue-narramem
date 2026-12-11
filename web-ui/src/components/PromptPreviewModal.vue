<script setup lang="ts">
import { ref, watch } from 'vue';
import { apiRequest } from '../api/client';
import NmIcon from './NmIcon.vue';
import NmModal from './ui/NmModal.vue';

const props = defineProps<{
  open: boolean;
  saveId: string;
  stPresetName: string;
  inputText: string;
  mutedIdentifiers: string[];
  unmutedIdentifiers: string[];
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'toggle-unmute', identifier: string): void;
}>();

const loading = ref(false);
const errorMsg = ref('');
const report = ref<any>(null);

const SOURCE_LABELS: Record<string, { text: string; color: string }> = {
  'st-preset': { text: '聊天预设', color: '#7ea3ec' },
  'st-inchat': { text: '深度插入', color: '#a78bfa' },
  'narramem-static': { text: '世界观常驻', color: '#66be88' },
  'narramem-persona': { text: '身份与用户画像', color: '#66be88' },
  'narramem-history': { text: '近期对话', color: '#8f8c84' },
  'narramem-dynamic': { text: '当前局势与记忆', color: '#d4a054' },
  'user-input': { text: '本轮输入', color: '#f3dfb9' },
};

async function runPreview() {
  if (!props.saveId) return;
  loading.value = true;
  errorMsg.value = '';
  try {
    report.value = await apiRequest(`/saves/${encodeURIComponent(props.saveId)}/preview-prompt`, {
      method: 'POST',
      body: {
        text: props.inputText || '（本轮输入预览占位）',
        stPresetName: props.stPresetName,
        mutedIdentifiers: props.mutedIdentifiers,
        unmutedIdentifiers: props.unmutedIdentifiers,
        autoMuteConflicts: true,
      },
    });
  } catch (err: any) {
    errorMsg.value = err?.message || '预览加载失败';
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.open, props.stPresetName, props.unmutedIdentifiers.join(',')],
  () => {
    if (props.open) void runPreview();
  },
  { immediate: true },
);
</script>

<template>
  <NmModal
    :open="open"
    title="提示词组装预览"
    subtitle="不消耗额度，实时核验最终发送给模型的消息顺序、世界观与动态记忆位置"
    max-width="xl"
    @close="emit('close')"
  >
    <div data-testid="prompt-preview-modal" class="space-y-4 text-xs">
      <div v-if="loading" class="text-center py-8" style="color: var(--fg-muted)">正在组装预览…</div>
      <div v-else-if="errorMsg" class="p-3 rounded-xl bg-red-950/60 text-red-200">{{ errorMsg }}</div>
      <template v-else-if="report">
        <div class="flex justify-end">
          <button
            class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border cursor-pointer text-[11px]"
            style="border-color: var(--border); color: var(--fg-muted)"
            :disabled="loading"
            @click="runPreview"
          >
            <NmIcon name="refresh" :size="11" />
            <span>重新预览</span>
          </button>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div class="nm-soft border rounded-xl p-2.5">
            <div style="color: var(--fg-muted)">当前预设</div>
            <div class="font-semibold mt-0.5 truncate">{{ stPresetName || '叙忆内置预设' }}</div>
          </div>
          <div class="nm-soft border rounded-xl p-2.5">
            <div style="color: var(--fg-muted)">消息总段数</div>
            <div class="font-semibold mt-0.5">{{ report.totalMessages }} 段</div>
          </div>
          <div class="nm-soft border rounded-xl p-2.5">
            <div style="color: var(--fg-muted)">预计长度</div>
            <div class="font-semibold mt-0.5">约 {{ report.estTokens }} tokens</div>
          </div>
          <div class="nm-soft border rounded-xl p-2.5">
            <div style="color: var(--fg-muted)">叙忆记忆槽位</div>
            <div class="font-semibold mt-0.5 inline-flex items-center gap-1" style="color: var(--ok)">
              <NmIcon :name="report.injectedSlots?.worldStatic && report.injectedSlots?.dynamicFeed ? 'check' : 'alert'" :size="13" />
              <span>{{ report.injectedSlots?.worldStatic && report.injectedSlots?.dynamicFeed ? '全部就绪' : '存在缺失' }}</span>
            </div>
          </div>
        </div>

        <div v-if="report.appliedOutboundScripts?.length > 0" class="nm-soft border rounded-xl p-3 space-y-1">
          <div class="font-semibold flex items-center gap-1.5" style="color: var(--ok)">
            <NmIcon name="code" :size="14" />
            <span>已应用出站脚本（outbound-messages）：{{ report.appliedOutboundScripts.join(' → ') }}</span>
          </div>
          <div class="text-[11px]" style="color: var(--fg-muted)">下方展示的即是经出站脚本重写后、实际发给模型 API 的最终消息数组。</div>
        </div>

        <div v-if="report.outboundScriptErrors?.length > 0" class="nm-soft border rounded-xl p-3 space-y-1" style="border-color: var(--danger)">
          <div class="font-semibold flex items-center gap-1.5" style="color: var(--danger)">
            <NmIcon name="alert" :size="14" />
            <span>出站脚本运行告警（已自动回退上一版消息，不影响发稿）：</span>
          </div>
          <div v-for="er in report.outboundScriptErrors" :key="er.name" class="text-[11px] font-mono">
            {{ er.name }}：{{ er.error }}
          </div>
        </div>

        <div v-if="report.conflicts?.length > 0" class="nm-soft border rounded-xl p-3 space-y-2">
          <div class="font-semibold flex items-center gap-1.5" style="color: var(--accent)">
            <NmIcon name="shield" :size="14" />
            <span>已自动停用 {{ report.conflicts.length }} 条冲突项（未修改原预设文件）：</span>
          </div>
          <div
            v-for="c in report.conflicts"
            :key="c.identifier"
            class="flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-lg border"
            style="background: var(--bg-elev); border-color: var(--border)"
          >
            <div>
              <span class="font-semibold">{{ c.name }}</span>
              <div class="text-[11px] mt-0.5" style="color: var(--fg-muted)">{{ c.reason }}</div>
            </div>
            <button
              class="px-2 py-1 rounded-lg border shrink-0 cursor-pointer text-[11px]"
              :style="unmutedIdentifiers.includes(c.identifier) ? 'border-color: var(--danger); color: var(--danger)' : 'border-color: var(--ok); color: var(--ok)'"
              @click="emit('toggle-unmute', c.identifier)"
            >
              {{ unmutedIdentifiers.includes(c.identifier) ? '已放行（点此关闭）' : '已停用（点此恢复）' }}
            </button>
          </div>
        </div>

        <div class="space-y-1.5">
          <div class="font-semibold">发送顺序（世界观常驻在前，当前局势与记忆紧贴本轮输入）：</div>
          <div
            v-for="seg in report.segments"
            :key="seg.index"
            class="nm-soft border rounded-xl p-2.5 space-y-1"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-1.5">
                <span class="font-mono opacity-60">#{{ seg.index + 1 }}</span>
                <span class="px-1.5 py-0.5 rounded font-mono text-[10px]" style="background: var(--bg-elev)">{{ seg.role }}</span>
                <span
                  class="px-1.5 py-0.5 rounded text-[10px] font-medium"
                  :style="{ background: 'var(--bg-elev)', color: SOURCE_LABELS[seg.source]?.color || 'var(--fg)' }"
                >
                  {{ SOURCE_LABELS[seg.source]?.text || seg.source }}
                </span>
                <span class="font-medium">{{ seg.label }}</span>
              </div>
              <span class="font-mono text-[11px]" style="color: var(--fg-muted)">{{ seg.chars }} 字 · ~{{ seg.estTokens }} tok</span>
            </div>
            <div class="text-[11px] font-mono opacity-75 break-all">{{ seg.preview }}</div>
          </div>
        </div>
      </template>
    </div>
  </NmModal>
</template>
