<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { reactive, watch } from "vue";
import type { ToolSettingField } from "@/shared/runtime/tool-settings";
import { isToolSettingValue } from "@/shared/runtime/tool-settings";
import type { ToolArguments, JsonValue } from "@/shared/runtime/tools";
const props = withDefaults(
  defineProps<{
    fields: ToolSettingField[];
    modelValue: ToolArguments;
    inherited?: boolean;
  }>(),
  { inherited: false }
);
const prefix = "tool-setting-" + crypto.randomUUID();
const emit = defineEmits<{
  "update:modelValue": [value: ToolArguments];
  valid: [value: boolean];
  draft: [value: boolean];
}>();
const text = reactive<Record<string, string>>({}),
  errors = reactive<Record<string, string>>({});
const owns = (name: string) =>
  Object.prototype.hasOwnProperty.call(props.modelValue, name);
const value = (field: ToolSettingField) =>
  owns(field.name)
    ? props.modelValue[field.name]
    : props.inherited
      ? undefined
      : field.defaultValue;
const complex = (field: ToolSettingField) =>
  ["array", "object", "json"].includes(field.type);
function report() {
  emit("valid", !Object.values(errors).some(Boolean));
  emit("draft", Object.keys(text).length > 0);
}
function update(name: string, value?: JsonValue) {
  const next = { ...props.modelValue };
  if (value === undefined) delete next[name];
  else next[name] = value;
  delete errors[name];
  emit("update:modelValue", next);
  report();
}
function reset(field: ToolSettingField) {
  delete text[field.name];
  update(field.name);
}
function jsonText(field: ToolSettingField) {
  const current = value(field);
  return (
    text[field.name] ??
    (current === undefined ? "" : JSON.stringify(current, null, 2))
  );
}
function editJson(field: ToolSettingField, input: string, commit = false) {
  text[field.name] = input;
  try {
    if (!input.trim()) {
      delete errors[field.name];
      if (commit) {
        update(field.name);
        delete text[field.name];
      }
    } else {
      const parsed: unknown = JSON.parse(input);
      if (!isToolSettingValue(field, parsed)) throw new Error("type");
      delete errors[field.name];
      if (commit) {
        update(field.name, parsed);
        delete text[field.name];
      }
    }
  } catch {
    errors[field.name] = "请输入有效的 " + field.type + " JSON；修正后应用此项";
  }
  report();
}
watch(
  () => props.modelValue,
  (next, before) => {
    for (const field of props.fields)
      if (
        JSON.stringify(next[field.name]) !==
        JSON.stringify(before?.[field.name])
      ) {
        delete text[field.name];
        delete errors[field.name];
      }
    report();
  }
);
</script>

<template>
  <div class="tool-settings-editor">
    <div
      v-for="field in fields"
      :key="field.name"
      class="setting-field"
      :data-tool-setting="field.name"
    >
      <div class="field-heading">
        <label :for="prefix + field.name">{{
          field.label || field.name
        }}</label>
        <el-button
          v-if="owns(field.name) || text[field.name] !== undefined"
          link
          size="small"
          @click="reset(field)"
          >{{ inherited ? "沿用全局配置" : "使用默认值" }}</el-button
        >
        <span v-else class="inherit-label">{{
          inherited ? "沿用全局配置" : "默认值"
        }}</span>
      </div>
      <el-select
        :id="prefix + field.name"
        v-if="field.type === 'boolean'"
        :model-value="
          owns(field.name) ? String(modelValue[field.name]) : 'inherit'
        "
        @update:model-value="
          update(
            field.name,
            $event === 'inherit' ? undefined : $event === 'true'
          )
        "
      >
        <el-option
          :label="
            inherited
              ? '沿用全局配置'
              : field.defaultValue === undefined
                ? '未设置'
                : '默认：' + (field.defaultValue ? '开启' : '关闭')
          "
          value="inherit"
        />
        <el-option label="开启" value="true" /><el-option
          label="关闭"
          value="false"
        />
      </el-select>
      <el-input-number
        :id="prefix + field.name"
        v-else-if="field.type === 'number' || field.type === 'integer'"
        :model-value="
          typeof value(field) === 'number'
            ? (value(field) as number)
            : undefined
        "
        :precision="field.type === 'integer' ? 0 : undefined"
        :placeholder="inherited ? '沿用全局配置' : '未设置'"
        @update:model-value="
          update(field.name, typeof $event === 'number' ? $event : undefined)
        "
      />
      <el-input
        :id="prefix + field.name"
        v-else-if="complex(field)"
        :model-value="jsonText(field)"
        type="textarea"
        :autosize="{ minRows: 2, maxRows: 8 }"
        :placeholder="inherited ? '沿用全局配置' : '输入 JSON'"
        @update:model-value="editJson(field, $event)"
        @change="editJson(field, $event, true)"
      />
      <el-input
        :id="prefix + field.name"
        v-else
        :model-value="
          typeof value(field) === 'string' ? (value(field) as string) : ''
        "
        :type="field.secret ? 'password' : 'text'"
        :show-password="field.secret"
        :placeholder="inherited ? '沿用全局配置' : '未设置'"
        @update:model-value="update(field.name, $event)"
      />
      <p v-if="errors[field.name]" class="field-error" role="alert">
        {{ errors[field.name] }}
      </p>
      <p v-if="field.description" class="field-description">
        {{ field.description }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.tool-settings-editor {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.setting-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.field-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.field-heading label {
  font-size: 13px;
  color: var(--text-color);
  overflow-wrap: anywhere;
}
.inherit-label,
.field-description {
  color: var(--text-color-secondary);
  font-size: 12px;
}
.field-description,
.field-error {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.field-error {
  color: var(--el-color-danger);
  font-size: 12px;
}
</style>
