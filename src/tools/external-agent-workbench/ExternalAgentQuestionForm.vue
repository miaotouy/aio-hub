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
    @submit.prevent="ready && !busy && emit('answer', answers)"
  >
    <strong>{{ question.title }}</strong>
    <label
      v-for="field in question.fields"
      :key="field.id"
      class="question-field"
    >
      <span>{{ field.label }}</span>
      <small v-if="field.description">{{ field.description }}</small>
      <el-select
        v-if="field.options"
        v-model="draft[field.id]"
        :aria-label="field.label"
        :multiple="field.multiple"
        :disabled="busy"
        clearable
        placeholder="选择回答"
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
  </form>
</template>

<style scoped>
.question-form {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--container-bg);
}
.question-field {
  display: grid;
  gap: 4px;
}
.question-field small {
  color: var(--text-color-secondary);
}
.question-actions {
  display: flex;
  justify-content: flex-end;
}
</style>
