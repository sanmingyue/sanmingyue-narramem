<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue';

const props = withDefaults(
  defineProps<{
    text: string;
    side?: 'top' | 'bottom';
  }>(),
  { side: 'top' },
);

const visible = ref(false);
const rootRef = ref<HTMLElement | null>(null);
const tipRef = ref<HTMLElement | null>(null);
const posStyle = ref<Record<string, string>>({
  top: '0px',
  left: '0px',
  visibility: 'hidden',
});
let timer: ReturnType<typeof setTimeout> | null = null;

function updatePosition() {
  const trigger = rootRef.value;
  if (!trigger) return;
  const rect = trigger.getBoundingClientRect();
  const tipW = tipRef.value?.offsetWidth || 180;
  const tipH = tipRef.value?.offsetHeight || 32;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pad = 8;

  let left = rect.left + rect.width / 2 - tipW / 2;
  left = Math.max(pad, Math.min(left, vw - tipW - pad));

  let top = props.side === 'bottom' ? rect.bottom + 6 : rect.top - tipH - 6;
  if (top < pad) top = rect.bottom + 6;
  if (top + tipH > vh - pad) top = Math.max(pad, rect.top - tipH - 6);

  posStyle.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    visibility: 'visible',
  };
}

function show() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(async () => {
    visible.value = true;
    posStyle.value = { top: '0px', left: '0px', visibility: 'hidden' };
    await nextTick();
    updatePosition();
  }, 180);
}

function hide() {
  if (timer) clearTimeout(timer);
  visible.value = false;
}

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer);
});
</script>

<template>
  <span
    ref="rootRef"
    class="relative inline-flex items-center"
    @mouseenter="show"
    @mouseleave="hide"
    @focusin="show"
    @focusout="hide"
  >
    <slot />
    <Teleport to="body">
      <span
        v-if="visible && text"
        ref="tipRef"
        role="tooltip"
        class="fixed z-[130] px-2.5 py-1 rounded-lg border text-[11px] leading-snug whitespace-normal max-w-[240px] shadow-lg pointer-events-none"
        :style="[
          posStyle,
          { background: 'var(--bg-elev)', borderColor: 'var(--border-strong)', color: 'var(--fg-strong)' },
        ]"
      >
        {{ text }}
      </span>
    </Teleport>
  </span>
</template>
