<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, reactive } from "vue";
import type {
  ExternalAgentAnswers,
  ExternalAgentQuestion,
} from "@/shared/runtime/external-agents";

const props = defineProps<{ question: ExternalAgentQuestion; busy: boolean }>();
const emit = defineEmits<{ answer: [answers?: ExternalAgentAnswers] }>();
const draft = reactive<ExternalAgentAnswers>(Object.create(null));
const answers = computed(() =>
  Object.fromEntries(
    Object.entries(draft).filter(([, value]) =>
      Array.isArray(value)
        ? value.length
        : typeof value === "string" && value.trim()
    )
  )
);
const ready = computed(
  () =>
    Object.keys(answers.value).length > 0 &&
    props.question.fields.every(
      (field) =>
        !field.required ||
        Object.prototype.hasOwnProperty.call(answers.value, field.id)
    )
);
</script>

<template>
  <form
    class="question-form"
    :data-task="question.taskId"
    data-task-pending
    tabindex="-1"
    @submit.prevent="ready && !busy && emit('answer', answers)"
  >
    <header class="question-head">等待回答</header>
    <div class="question-body">
      <strong class="question-title">{{ question.title }}</strong>
      <label
        v-for="field in question.fields"
        :key="field.id"
        class="question-field"
      >
        <span class="field-label">
          <span class="field-label-text">{{ field.label }}</span>
          <em v-if="field.required" class="field-required">必填</em>
        </span>
        <small v-if="field.description" class="field-description">{{
          field.description
        }}</small>
        <el-select
          v-if="field.options"
          v-model="draft[field.id]"
          class="question-select"
          :aria-label="field.label"
          :aria-required="field.required || undefined"
          :multiple="field.multiple"
          :disabled="busy"
          clearable
          :placeholder="field.multiple ? '选择回答（可多选）' : '选择回答'"
        >
          <el-option
            v-for="option in field.options"
            :key="option.value"
            :label="option.label"
            :value="option.value"
          />
        </el-select>
        <el-input
          v-else
          :model-value="String(draft[field.id] ?? '')"
          :aria-label="field.description || field.label"
          :aria-required="field.required || undefined"
          :disabled="busy"
          maxlength="12000"
          @update:model-value="draft[field.id] = String($event)"
        />
      </label>
      <div class="question-actions">
        <el-button size="small" :disabled="busy" @click="emit('answer')"
          >跳过</el-button
        >
        <el-button
          size="small"
          native-type="submit"
          type="primary"
          :disabled="!ready || busy"
        >
          提交回答
        </el-button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.question-form {
  display: grid;
  gap: 0;
  min-width: 0;
  border: 1px solid
    color-mix(in srgb, var(--warning-color) 55%, var(--border-color));
  border-radius: 8px;
  background: var(--card-bg);
  overflow-wrap: anywhere;
}
.question-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 7px 11px;
  border-bottom: 1px solid
    color-mix(in srgb, var(--warning-color) 55%, var(--border-color));
  border-radius: 7px 7px 0 0;
  background: color-mix(in srgb, var(--warning-color) 14%, transparent);
  color: var(--text-color);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.5;
}
.question-head::before {
  content: "";
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--warning-color);
}
.question-body {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 9px 11px 10px;
}
.question-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
  color: var(--text-color);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.question-field {
  display: grid;
  gap: 4px;
  min-width: 0;
  font-size: 13px;
}
.field-label {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  font-weight: 500;
  line-height: 1.5;
}
.field-label-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.field-required {
  font-size: 11px;
  font-style: normal;
  line-height: 1.6;
  color: var(--danger-color);
}
.field-description {
  color: var(--text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.question-select {
  width: min(100%, 260px);
}
.question-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 2px;
}
.question-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>
