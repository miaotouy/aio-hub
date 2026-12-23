<script setup lang="ts">
import { computed, ref } from "vue";
import { parseNativeArguments } from "@/shared/chat/native-tool-history";

const raw = defineModel<string>({ required: true });
defineProps<{ readonly?: boolean }>();
defineEmits<{ save: []; cancel: [] }>();
const args = computed(() => parseNativeArguments(raw.value));
const mode = ref(
  args.value && Object.keys(args.value).length ? "fields" : "json"
);

function setField(key: string, value: string) {
  raw.value = JSON.stringify({ ...args.value, [key]: value }, null, 2);
}
</script>

<template>
  <div
    class="native-argument-editor"
    @keydown.ctrl.enter.prevent.stop="$emit('save')"
    @keydown.esc.stop="$emit('cancel')"
  >
    <el-radio-group v-model="mode" size="small" aria-label="工具参数编辑方式">
      <el-radio-button value="fields" :disabled="!args">字段</el-radio-button>
      <el-radio-button value="json">JSON</el-radio-button>
    </el-radio-group>
    <el-input
      v-if="mode === 'json' || !args"
      v-model="raw"
      type="textarea"
      :readonly="readonly"
      aria-label="工具参数 JSON"
      :autosize="{ minRows: 5, maxRows: 20 }"
      spellcheck="false"
    />
    <template v-else>
      <label v-for="(value, key) in args" :key="key">
        <span>{{ key }}</span>
        <el-input
          v-if="typeof value === 'string'"
          :model-value="value"
          type="textarea"
          :readonly="readonly"
          :autosize="{ minRows: 1, maxRows: 16 }"
          spellcheck="false"
          @update:model-value="(text: string) => setField(key, text)"
        />
        <pre v-else>{{ JSON.stringify(value, null, 2) }}</pre>
      </label>
    </template>
    <small v-if="!args" role="status">工具参数须为有效的 JSON 对象。</small>
  </div>
</template>

<style scoped>
.native-argument-editor,
label {
  display: grid;
  gap: 6px;
}
.native-argument-editor :deep(textarea),
pre {
  font-family: var(--font-family-mono, monospace);
}
pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
small {
  color: var(--el-color-danger);
}
</style>
