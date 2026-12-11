<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { apiRequest } from '../api/client';
import NmIcon from './NmIcon.vue';
import NmModal from './ui/NmModal.vue';
import NmPopconfirm from './ui/NmPopconfirm.vue';

export interface PersonaCardItem {
  name: string;
  mode: 'character' | 'narrator';
  summary: string;
  body: string;
  isDefault: boolean;
  updatedAt: string;
}

export interface StNativePersonaItem {
  avatarKey: string;
  name: string;
  description: string;
  isDefault: boolean;
  avatarUrl: string;
}

export interface PersonasPayload {
  roles: PersonaCardItem[];
  defaultRole: string;
  stPersonas: StNativePersonaItem[];
}

const emit = defineEmits<{
  (e: 'updated', data: PersonasPayload): void;
  (e: 'toast', payload: { text: string; tone?: 'info' | 'success' | 'warning' }): void;
}>();

const loading = ref(false);
const roles = ref<PersonaCardItem[]>([]);
const defaultRole = ref('');
const stPersonas = ref<StNativePersonaItem[]>([]);

const editorOpen = ref(false);
const editingOrigName = ref('');
const form = ref({
  name: '',
  mode: 'character' as 'character' | 'narrator',
  summary: '',
  body: '',
  setDefault: false,
});

const ROLE_TEMPLATES = [
  {
    label: '模板：具体主角人设',
    mode: 'character' as const,
    summary: '冷静克制、重诺轻言的旅人',
    body: `外貌：身形修长，神色沉静，常穿深色便服，举止利落。\n性格：外冷内热，观察力敏锐，不喜多言，习惯先听人说完再做判断。\n行事习惯：遇事冷静权衡，绝不轻易受激；重视约定，对信任的人护短。\n叙事边界：请不要替我决定台词、心理活动或关键动作，把反应留给我自己演。`,
  },
  {
    label: '模板：旁白 / 观察者',
    mode: 'narrator' as const,
    summary: '以第三人称镜头旁观并引导世界运转',
    body: `身份定位：不作为实体角色强行介入场景，以镜头和命运的视角观察在场人物的言行与暗涌。\n互动方式：我会通过简短的场景指令、事件触发或镜头调度来推进故事，请直接让在场角色按各自性格自然演下去。`,
  },
];

async function loadPersonas() {
  loading.value = true;
  try {
    const res = await apiRequest<PersonasPayload>('/personas');
    roles.value = res.roles || [];
    defaultRole.value = res.defaultRole || '';
    stPersonas.value = res.stPersonas || [];
    emit('updated', {
      roles: roles.value,
      defaultRole: defaultRole.value,
      stPersonas: stPersonas.value,
    });
  } catch (err: any) {
    emit('toast', { text: `读取用户人设失败：${err?.message || String(err)}`, tone: 'warning' });
  } finally {
    loading.value = false;
  }
}

function openCreate(tpl?: (typeof ROLE_TEMPLATES)[number]) {
  editingOrigName.value = '';
  form.value = {
    name: '',
    mode: tpl?.mode || 'character',
    summary: tpl?.summary || '',
    body: tpl?.body || '',
    setDefault: roles.value.length === 0,
  };
  editorOpen.value = true;
}

function openEdit(r: PersonaCardItem) {
  editingOrigName.value = r.name;
  form.value = {
    name: r.name,
    mode: r.mode,
    summary: r.summary || '',
    body: r.body || '',
    setDefault: r.isDefault,
  };
  editorOpen.value = true;
}

async function savePersona() {
  const name = form.value.name.trim();
  const body = form.value.body.trim();
  if (!name || !body) {
    emit('toast', { text: '请填写身份名称与完整人设正文', tone: 'warning' });
    return;
  }
  try {
    const isEdit = Boolean(editingOrigName.value);
    await apiRequest('/personas', {
      method: 'POST',
      body: {
        name,
        mode: form.value.mode,
        summary: form.value.summary.trim(),
        body,
        overwrite: isEdit,
        renameFrom: isEdit && editingOrigName.value !== name ? editingOrigName.value : undefined,
        setDefault: form.value.setDefault,
      },
    });
    editorOpen.value = false;
    emit('toast', { text: isEdit ? `已更新身份卡「${name}」` : `已新建身份卡「${name}」`, tone: 'success' });
    await loadPersonas();
  } catch (err: any) {
    emit('toast', { text: `保存失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function toggleDefault(name: string, isCurrentlyDefault: boolean) {
  try {
    await apiRequest('/personas/default', {
      method: 'POST',
      body: { name: isCurrentlyDefault ? '' : name },
    });
    emit('toast', {
      text: isCurrentlyDefault ? '已取消默认身份卡' : `已将「${name}」设为默认身份卡（开新局自动预选）`,
      tone: 'success',
    });
    await loadPersonas();
  } catch (err: any) {
    emit('toast', { text: `设置默认失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function deletePersona(name: string) {
  try {
    await apiRequest(`/personas/${encodeURIComponent(name)}`, { method: 'DELETE' });
    emit('toast', { text: `已删除身份卡「${name}」`, tone: 'info' });
    await loadPersonas();
  } catch (err: any) {
    emit('toast', { text: `删除失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

async function importFromStPersona(st: StNativePersonaItem) {
  try {
    await apiRequest('/personas/import-st', {
      method: 'POST',
      body: {
        avatarKey: st.avatarKey,
        name: st.name,
        setDefault: roles.value.length === 0,
      },
    });
    emit('toast', { text: `已将酒馆人设「${st.name}」导入为叙忆身份卡`, tone: 'success' });
    await loadPersonas();
  } catch (err: any) {
    emit('toast', { text: `导入失败：${err?.message || String(err)}`, tone: 'warning' });
  }
}

onMounted(() => void loadPersonas());
</script>

<template>
  <section data-testid="persona-manager" class="nm-surface border rounded-2xl p-5 space-y-4 text-xs">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="text-sm font-bold" style="color: var(--fg-strong)">用户人设（我的身份卡）</h2>
        <p class="text-[11.5px] mt-0.5" style="color: var(--fg-muted)">
          创建并管理你常演的主角人设或「旁白 / 观察者」身份；开新局自动预选默认卡，也支持局内随时微调，并自动同步原版酒馆人设。
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          data-testid="btn-create-persona"
          class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
          style="background: var(--accent); color: var(--accent-ink)"
          @click="openCreate()"
        >
          <NmIcon name="plus" :size="12" />
          <span>新建身份卡</span>
        </button>
        <button
          class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border cursor-pointer"
          style="border-color: var(--border); color: var(--fg-muted)"
          :disabled="loading"
          @click="loadPersonas"
        >
          <NmIcon name="refresh" :size="12" />
          <span>刷新</span>
        </button>
      </div>
    </div>

    <!-- 快捷新建模板 -->
    <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
      <span style="color: var(--fg-muted)">快速套用模板：</span>
      <button
        v-for="tpl in ROLE_TEMPLATES"
        :key="tpl.label"
        class="px-2.5 py-1 rounded-lg border nm-soft cursor-pointer hover:opacity-85"
        style="border-color: var(--border); color: var(--accent)"
        @click="openCreate(tpl)"
      >
        {{ tpl.label }}
      </button>
    </div>

    <!-- 叙忆身份卡列表 -->
    <div v-if="loading && roles.length === 0" class="py-4 text-center" style="color: var(--fg-muted)">正在加载身份卡…</div>
    <div v-else-if="roles.length === 0" class="nm-soft border rounded-xl p-4 text-center space-y-1.5" style="border-color: var(--border); color: var(--fg-muted)">
      <div>还没有叙忆身份卡。新建一张后，写手每一轮都会严格遵循你的外貌、性格与底线，不再把你写走形。</div>
    </div>
    <div v-else class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
      <div
        v-for="r in roles"
        :key="r.name"
        :data-testid="`persona-card-${r.name}`"
        class="nm-soft border rounded-xl p-3 space-y-2 flex flex-col justify-between"
        :style="r.isDefault ? 'border-color: var(--accent-line)' : 'border-color: var(--border)'"
      >
        <div class="space-y-1">
          <div class="flex flex-wrap items-center justify-between gap-1.5">
            <div class="flex flex-wrap items-center gap-1.5 min-w-0">
              <span class="font-semibold text-[13px] truncate" style="color: var(--fg-strong)">{{ r.name }}</span>
              <span
                class="px-1.5 py-0.5 rounded text-[10px]"
                :style="r.mode === 'narrator' ? 'background: var(--bg-elev); color: var(--fg-muted)' : 'background: var(--accent-soft); color: var(--accent)'"
              >
                {{ r.mode === 'narrator' ? '旁白 / 观察者' : '具体角色' }}
              </span>
              <span
                v-if="r.isDefault"
                class="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                style="background: var(--accent); color: var(--accent-ink)"
              >
                默认
              </span>
            </div>
          </div>
          <div v-if="r.summary" class="text-[11px]" style="color: var(--fg)">{{ r.summary }}</div>
          <div class="text-[11px] line-clamp-2 leading-relaxed" style="color: var(--fg-muted)">{{ r.body }}</div>
        </div>

        <div class="flex flex-wrap items-center justify-end gap-1.5 pt-1 border-t" style="border-color: var(--border)">
          <button
            class="px-2 py-0.5 rounded-lg border cursor-pointer text-[11px]"
            :style="r.isDefault ? 'border-color: var(--accent-line); color: var(--accent)' : 'border-color: var(--border); color: var(--fg-muted)'"
            @click="toggleDefault(r.name, r.isDefault)"
          >
            {{ r.isDefault ? '取消默认' : '设为默认' }}
          </button>
          <button
            class="px-2.5 py-0.5 rounded-lg border cursor-pointer text-[11px]"
            style="border-color: var(--border)"
            @click="openEdit(r)"
          >
            编辑
          </button>
          <NmPopconfirm
            :title="`删除身份卡「${r.name}」？`"
            desc="已有存档里保存的独立人设快照不受影响。"
            confirm-text="删除"
            danger
            @confirm="deletePersona(r.name)"
          >
            <button
              class="p-1 rounded-lg border cursor-pointer"
              style="border-color: var(--border); color: var(--danger)"
              title="删除身份卡"
            >
              <NmIcon name="trash" :size="11" />
            </button>
          </NmPopconfirm>
        </div>
      </div>
    </div>

    <!-- 原版 SillyTavern 用户人设（只读自动同步，支持一键导入） -->
    <div v-if="stPersonas.length > 0" class="space-y-2 pt-2 border-t" style="border-color: var(--border)">
      <div class="text-[11px] font-semibold" style="color: var(--fg-muted)">
        原版 SillyTavern 用户人设（已自动识别 {{ stPersonas.length }} 个，开新局可直接选用或一键导入编辑）
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
        <div
          v-for="sp in stPersonas"
          :key="sp.avatarKey"
          class="nm-soft border rounded-xl p-2.5 flex items-center justify-between gap-2.5"
          style="border-color: var(--border)"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <img
              :src="sp.avatarUrl"
              :alt="sp.name"
              class="w-9 h-9 rounded-lg object-cover border shrink-0"
              style="border-color: var(--border)"
              @error="($event.target as HTMLImageElement).style.display = 'none'"
            />
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="font-semibold truncate" style="color: var(--fg-strong)">{{ sp.name }}</span>
                <span v-if="sp.isDefault" class="text-[10px] px-1.5 py-0.5 rounded" style="background: var(--bg-elev); color: var(--accent)">酒馆默认</span>
              </div>
              <div class="text-[11px] truncate" style="color: var(--fg-muted)">{{ sp.description || '（原版人设未填描述）' }}</div>
            </div>
          </div>
          <button
            class="px-2.5 py-1 rounded-lg border cursor-pointer shrink-0 text-[11px]"
            style="border-color: var(--accent-line); color: var(--accent)"
            @click="importFromStPersona(sp)"
          >
            导入为身份卡
          </button>
        </div>
      </div>
    </div>

    <!-- 新建 / 编辑身份卡弹窗 -->
    <NmModal
      :open="editorOpen"
      :title="editingOrigName ? `编辑身份卡「${editingOrigName}」` : '新建用户身份卡'"
      subtitle="保存在本地 narramem/roles/ 目录，开新局时直接注入写手 <用户角色> 槽位"
      max-width="lg"
      @close="editorOpen = false"
    >
      <div class="space-y-3 text-xs">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label class="space-y-1">
            <span class="font-semibold" style="color: var(--fg-strong)">身份名称</span>
            <input
              v-model="form.name"
              data-testid="input-persona-name"
              placeholder="例如：沈渡 / 洛尘 / 旁白视角"
              class="w-full nm-soft border rounded-lg px-3 py-2"
            />
          </label>
          <div class="space-y-1">
            <span class="font-semibold block" style="color: var(--fg-strong)">身份模式</span>
            <div class="flex gap-1.5">
              <button
                type="button"
                class="flex-1 px-2.5 py-2 rounded-lg border cursor-pointer transition"
                :style="
                  form.mode === 'character'
                    ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent); font-weight: 600'
                    : 'border-color: var(--border); color: var(--fg-muted)'
                "
                @click="form.mode = 'character'"
              >
                具体角色
              </button>
              <button
                type="button"
                class="flex-1 px-2.5 py-2 rounded-lg border cursor-pointer transition"
                :style="
                  form.mode === 'narrator'
                    ? 'background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent); font-weight: 600'
                    : 'border-color: var(--border); color: var(--fg-muted)'
                "
                @click="form.mode = 'narrator'"
              >
                旁白 / 观察者
              </button>
            </div>
          </div>
        </div>

        <label class="block space-y-1">
          <span style="color: var(--fg-muted)">一句话简介（选填，列表展示用）</span>
          <input
            v-model="form.summary"
            placeholder="例如：冷静克制的年轻剑修，外冷内热"
            class="w-full nm-soft border rounded-lg px-3 py-2"
          />
        </label>

        <label class="block space-y-1">
          <span class="font-semibold" style="color: var(--fg-strong)">完整人设正文</span>
          <textarea
            v-model="form.body"
            data-testid="input-persona-body"
            rows="9"
            placeholder="写下外貌特征、性格倾向、说话与行事习惯、背景与禁区等…"
            class="w-full nm-soft border rounded-lg p-3 leading-relaxed"
          ></textarea>
        </label>

        <label class="inline-flex items-center gap-2 cursor-pointer select-none">
          <input v-model="form.setDefault" type="checkbox" />
          <span>设为默认身份卡（下次开新局自动预选）</span>
        </label>
      </div>

      <template #footer>
        <button class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style="border-color: var(--border)" @click="editorOpen = false">取消</button>
        <button
          data-testid="btn-save-persona"
          class="px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
          style="background: var(--accent); color: var(--accent-ink)"
          @click="savePersona"
        >
          保存身份卡
        </button>
      </template>
    </NmModal>
  </section>
</template>
