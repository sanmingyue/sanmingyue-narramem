<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import NmIcon from '../NmIcon.vue';

withDefaults(
  defineProps<{
    title: string;
    desc?: string;
    confirmText?: string;
    cancelText?: string;
    danger?: boolean;
    align?: 'left' | 'right';
  }>(),
  { confirmText: '确认', cancelText: '取消', danger: true, align: 'right' },
);

const emit = defineEmits<{
  (e: 'confirm'): void;
}>();

const open = ref(false);
const rootRef = ref<HTMLElement | null>(null);

function onDocClick(ev: MouseEvent) {
  if (!open.value) return;
  if (rootRef.value && !rootRef.value.contains(ev.target as Node)) {
    open.value = false;
  }
}

function onKeydown(ev: KeyboardEvent) {
  if (ev.key === 'Escape' && open.value) open.value = false;
}

function handleConfirm() {
  open.value = false;
  emit('confirm');
}

onMounted(() => {
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKeydown);
});
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick);
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <span ref="rootRef" class="relative inline-flex items-center">
    <span class="inline-flex items-center" @click.stop="open = !open">
      <slot />
    </span>

    <div
      v-if="open"
      data-testid="nm-popconfirm"
      :class="align === 'left' ? 'left-0' : 'right-0'"
      class="absolute bottom-full mb-2 z-50 w-60 rounded-xl border p-3 shadow-2xl space-y-2 text-xs text-left"
      style="background: var(--bg-elev); border-color: var(--border-strong); color: var(--fg)"
      @click.stop
    >
      <div class="flex items-start gap-2">
        <span class="mt-0.5 shrink-0" :style="danger ? 'color: var(--danger)' : 'color: var(--accent)'">
          <NmIcon name="alert" :size="14" />
        </span>
        <div class="space-y-0.5">
          <div class="font-semibold" style="color: var(--fg-strong)">{{ title }}</div>
          <div v-if="desc" class="text-[11px] leading-relaxed" style="color: var(--fg-muted)">{{ desc }}</div>
        </div>
      </div>
      <div class="flex justify-end gap-1.5 pt-1">
        <button
          class="px-2.5 py-1 rounded-lg border cursor-pointer text-[11px]"
          style="border-color: var(--border); color: var(--fg-muted)"
          @click="open = false"
        >
          {{ cancelText }}
        </button>
        <button
          data-testid="nm-popconfirm-ok"
          class="px-2.5 py-1 rounded-lg font-semibold cursor-pointer text-[11px]"
          :style="danger ? 'background: var(--danger); color: #fff' : 'background: var(--accent); color: var(--accent-ink)'"
          @click="handleConfirm"
        >
          {{ confirmText }}
        </button>
      </div>
    </div>
  </span>
</template>
