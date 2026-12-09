<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import NmIcon from '../NmIcon.vue';

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    subtitle?: string;
    maxWidth?: 'sm' | 'md' | 'lg' | 'xl';
  }>(),
  { maxWidth: 'md' },
);

const emit = defineEmits<{
  (e: 'close'): void;
}>();

function onKeydown(ev: KeyboardEvent) {
  if (ev.key === 'Escape' && props.open) emit('close');
}

onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown));

const widthClass = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
};
</script>

<template>
  <div
    v-if="open"
    role="dialog"
    aria-modal="true"
    class="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
    @click.self="emit('close')"
  >
    <div
      :class="widthClass[maxWidth]"
      class="nm-surface border rounded-2xl w-full max-h-[88dvh] flex flex-col overflow-hidden shadow-2xl"
    >
      <header class="px-5 py-3.5 border-b flex items-center justify-between gap-3 shrink-0" style="border-color: var(--border)">
        <div class="min-w-0">
          <h3 class="text-sm font-bold truncate" style="color: var(--fg-strong); font-family: var(--font-prose)">
            {{ title }}
          </h3>
          <div v-if="subtitle" class="text-[11px] mt-0.5 truncate" style="color: var(--fg-muted)">{{ subtitle }}</div>
        </div>
        <button
          class="p-1.5 rounded-lg nm-soft border cursor-pointer shrink-0 inline-flex items-center justify-center"
          style="color: var(--fg-muted)"
          aria-label="关闭窗口"
          @click="emit('close')"
        >
          <NmIcon name="x" :size="14" />
        </button>
      </header>

      <div class="flex-1 overflow-y-auto p-5">
        <slot />
      </div>

      <footer
        v-if="$slots.footer"
        class="px-5 py-3 border-t flex items-center justify-end gap-2 shrink-0"
        style="border-color: var(--border)"
      >
        <slot name="footer" />
      </footer>
    </div>
  </div>
</template>
