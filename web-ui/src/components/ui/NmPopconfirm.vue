<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import NmIcon from '../NmIcon.vue';

const props = withDefaults(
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
const popoverRef = ref<HTMLElement | null>(null);
const posStyle = ref<Record<string, string>>({
  top: '0px',
  left: '0px',
  visibility: 'hidden',
});

function updatePosition() {
  const trigger = rootRef.value;
  if (!trigger) return;
  const rect = trigger.getBoundingClientRect();
  const popW = popoverRef.value?.offsetWidth || 248;
  const popH = popoverRef.value?.offsetHeight || 128;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pad = 10;

  let left = props.align === 'left' ? rect.left : rect.right - popW;
  left = Math.max(pad, Math.min(left, vw - popW - pad));

  // 优先向上展开；若上方空间不足（如顶部栏/侧边栏首项），自动向下翻转，绝不被裁切到屏外
  let top = rect.top - popH - 8;
  if (top < pad) {
    top = rect.bottom + 8;
  }
  if (top + popH > vh - pad) {
    top = Math.max(pad, vh - popH - pad);
  }

  posStyle.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    visibility: 'visible',
  };
}

async function toggleOpen() {
  open.value = !open.value;
  if (open.value) {
    posStyle.value = { top: '0px', left: '0px', visibility: 'hidden' };
    await nextTick();
    updatePosition();
  }
}

function onDocClick(ev: MouseEvent) {
  if (!open.value) return;
  const target = ev.target as Node;
  if (rootRef.value?.contains(target) || popoverRef.value?.contains(target)) {
    return;
  }
  open.value = false;
}

function onKeydown(ev: KeyboardEvent) {
  if (ev.key === 'Escape' && open.value) open.value = false;
}

function onViewportChange() {
  if (open.value) updatePosition();
}

function handleConfirm() {
  open.value = false;
  emit('confirm');
}

onMounted(() => {
  document.addEventListener('click', onDocClick, true);
  document.addEventListener('keydown', onKeydown);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('scroll', onViewportChange, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick, true);
  document.removeEventListener('keydown', onKeydown);
  window.removeEventListener('resize', onViewportChange);
  window.removeEventListener('scroll', onViewportChange, true);
});
</script>

<template>
  <span ref="rootRef" class="relative inline-flex items-center">
    <span class="inline-flex items-center" @click.stop="toggleOpen">
      <slot />
    </span>

    <Teleport to="body">
      <div
        v-if="open"
        ref="popoverRef"
        data-testid="nm-popconfirm"
        class="fixed z-[120] w-62 max-w-[calc(100vw-20px)] rounded-xl border p-3 shadow-2xl space-y-2 text-xs text-left"
        :style="[
          posStyle,
          { background: 'var(--bg-elev)', borderColor: 'var(--border-strong)', color: 'var(--fg)' },
        ]"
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
    </Teleport>
  </span>
</template>
