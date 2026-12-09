<script setup lang="ts">
import { ref } from 'vue';

withDefaults(
  defineProps<{
    text: string;
    side?: 'top' | 'bottom';
  }>(),
  { side: 'top' },
);

const visible = ref(false);
let timer: ReturnType<typeof setTimeout> | null = null;

function show() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    visible.value = true;
  }, 200);
}

function hide() {
  if (timer) clearTimeout(timer);
  visible.value = false;
}
</script>

<template>
  <span class="relative inline-flex items-center" @mouseenter="show" @mouseleave="hide" @focusin="show" @focusout="hide">
    <slot />
    <span
      v-if="visible && text"
      role="tooltip"
      :class="side === 'bottom' ? 'top-full mt-1.5' : 'bottom-full mb-1.5'"
      class="absolute left-1/2 -translate-x-1/2 z-50 px-2.5 py-1 rounded-lg border text-[11px] leading-snug whitespace-nowrap max-w-[260px] shadow-lg pointer-events-none"
      style="background: var(--bg-elev); border-color: var(--border-strong); color: var(--fg-strong)"
    >
      {{ text }}
    </span>
  </span>
</template>
