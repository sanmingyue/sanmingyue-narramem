<script setup lang="ts">
import NmIcon from '../NmIcon.vue';

withDefaults(
  defineProps<{
    tone?: 'info' | 'warning' | 'error';
    title?: string;
    closable?: boolean;
  }>(),
  { tone: 'info', closable: false },
);

const emit = defineEmits<{
  (e: 'close'): void;
}>();
</script>

<template>
  <div
    role="alert"
    class="rounded-xl border px-3.5 py-2.5 text-xs flex items-start justify-between gap-3"
    :style="
      tone === 'error'
        ? 'background: rgba(226, 120, 114, 0.12); border-color: rgba(226, 120, 114, 0.36); color: var(--fg-strong)'
        : tone === 'warning'
          ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--fg-strong)'
          : 'background: var(--bg-soft); border-color: var(--border-strong); color: var(--fg)'
    "
  >
    <div class="flex items-start gap-2 min-w-0">
      <span
        class="mt-0.5 shrink-0"
        :style="tone === 'error' ? 'color: var(--danger)' : tone === 'warning' ? 'color: var(--accent)' : 'color: var(--info)'"
      >
        <NmIcon :name="tone === 'error' || tone === 'warning' ? 'alert' : 'eye'" :size="14" />
      </span>
      <div class="space-y-0.5 min-w-0">
        <div v-if="title" class="font-semibold">{{ title }}</div>
        <div class="leading-relaxed opacity-90"><slot /></div>
      </div>
    </div>
    <div class="flex items-center gap-2 shrink-0">
      <slot name="action" />
      <button
        v-if="closable"
        class="p-0.5 rounded hover:opacity-80 cursor-pointer"
        style="color: var(--fg-muted)"
        aria-label="关闭提示"
        @click="emit('close')"
      >
        <NmIcon name="x" :size="13" />
      </button>
    </div>
  </div>
</template>
