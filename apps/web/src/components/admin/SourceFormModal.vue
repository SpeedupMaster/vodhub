<script setup lang="ts">
import type { SourceSummary } from '@vodhub/shared';
import { reactive, ref, watch } from 'vue';
import { api, type SourceInput } from '../../api.ts';
import AdminSheet from './AdminSheet.vue';

const props = defineProps<{
  open: boolean;
  source: SourceSummary | null;
}>();

const emit = defineEmits<{
  close: [];
  saved: [createdId: number | null];
  flash: [msg: string];
}>();

const emptyForm = (): SourceInput & { id: number | null; headersText: string; backupText: string } => ({
  id: null,
  name: '',
  apiUrl: '',
  format: 'json',
  enabled: true,
  weight: 50,
  requestIntervalMs: 500,
  headers: {},
  adFilter: true,
  backupUrls: [],
  headersText: '',
  backupText: '',
});

const form = reactive(emptyForm());
const formError = ref('');
const saving = ref(false);

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    Object.assign(form, emptyForm());
    formError.value = '';
    const s = props.source;
    if (s) {
      Object.assign(form, {
        ...s,
        headersText: Object.entries(s.headers)
          .map(([k, v]) => `${k}: ${v}`)
          .join('\n'),
        backupText: s.backupUrls.join('\n'),
      });
    }
  },
  { immediate: true },
);

function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

async function submitForm() {
  saving.value = true;
  formError.value = '';
  const body: SourceInput = {
    name: form.name,
    apiUrl: form.apiUrl,
    format: form.format,
    enabled: form.enabled,
    weight: Number(form.weight),
    requestIntervalMs: Number(form.requestIntervalMs),
    headers: parseHeaders(form.headersText),
    adFilter: form.adFilter,
    backupUrls: form.backupText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean),
  };
  try {
    if (form.id) {
      await api.admin.updateSource(form.id, body);
      emit('flash', '采集源已保存');
      emit('saved', null);
    } else {
      const { id } = await api.admin.createSource(body);
      emit('flash', '已添加，正在自动绑定分类…');
      await api.admin.refreshCategories(id).catch(() => {});
      emit('saved', id);
    }
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AdminSheet
    :open="open"
    :title="form.id ? '编辑采集源' : '添加采集源'"
    subtitle="兼容苹果 CMS v10 接口，仅采集 m3u8 线路"
    :width="540"
    @close="emit('close')"
  >
    <form id="source-form" class="form" @submit.prevent="submitForm">
      <label class="field">名称<input v-model="form.name" class="input" required maxlength="40" /></label>
      <label class="field">
        接口地址
        <input v-model="form.apiUrl" class="input mono" required type="url" placeholder="https://example.com/api.php/provide/vod" />
      </label>
      <label class="field">
        备用接口地址（可选，每行一个，最多 5 个）
        <textarea v-model="form.backupText" class="input mono" rows="2" placeholder="https://backup.example.com/api.php/provide/vod" />
      </label>
      <div class="two">
        <label class="field">
          数据格式
          <select v-model="form.format" class="input">
            <option value="json">JSON</option>
            <option value="xml">XML</option>
          </select>
        </label>
        <label class="field">权重（0–1000）<input v-model.number="form.weight" class="input mono" type="number" min="0" max="1000" /></label>
      </div>
      <label class="field">请求间隔（毫秒，防止被源站封禁）<input v-model.number="form.requestIntervalMs" class="input mono" type="number" min="0" max="60000" step="100" /></label>
      <label class="field">
        额外请求头（可选，每行一个，如 User-Agent: xxx）
        <textarea v-model="form.headersText" class="input mono" rows="2" />
      </label>
      <label class="check"><input v-model="form.enabled" type="checkbox" /> 启用此采集源</label>
      <label class="check"><input v-model="form.adFilter" type="checkbox" /> 去广告（播放时经服务端代理过滤插播广告）</label>
      <p v-if="formError" class="error-box" role="alert">{{ formError }}</p>
    </form>

    <template #footer>
      <span></span>
      <div class="row">
        <button type="button" class="btn small ghost" @click="emit('close')">取消</button>
        <button type="submit" form="source-form" class="btn small primary" :disabled="saving">
          {{ saving ? '保存中…' : '保存' }}
        </button>
      </div>
    </template>
  </AdminSheet>
</template>

<style scoped>
.form { display: grid; gap: 14px; }
.form p { margin: 0; font-size: 13px; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
@media (max-width: 640px) {
  .two { grid-template-columns: 1fr; }
}
</style>
