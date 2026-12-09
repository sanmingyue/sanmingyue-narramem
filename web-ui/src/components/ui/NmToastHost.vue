<script setup lang="ts">
import NmIcon from '../NmIcon.vue';

export interface ToastItem {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'warning';
}

defineProps<{
  items: ToastItem[];
}>();
</script>

<template>
  <div
    aria-live="polite"
    class="fixed right-5 bottom-20 lg:bottom-5 z-50 flex flex-col items-end gap-2 pointer-events-none max-w-[88vw]"
  >
    <div
      v-for="item in items"
      :key="item.id"
      data-testid="nm-toast"
      class="px-3.5 py-2 rounded-xl border text-xs font-medium shadow-xl inline-flex items-center gap-2 nm-glass"
      :style="
        item.tone === 'success'
          ? 'border-color: var(--ok); color: var(--fg-strong)'
          : item.tone === 'warning'
            ? 'border-color: var(--accent-line); color: var(--fg-strong)'
            : 'border-color: var(--border-strong); color: var(--fg-strong)'
      "
    >
      <span
        class="inline-flex items-center"
        :style="
          item.tone === 'success'
            ? 'color: var(--ok)'
            : item.tone === 'warning'
              ? 'color: var(--accent)'
              : 'color: var(--info)'
        "
      >
        <NmIcon :name="item.tone === 'success' ? 'check' : item.tone === 'warning' ? 'alert' : 'sparkles'" :size="13" />
      </span>
      <span>{{ item.text }}</span>
    </div>
  </div>
</template>
