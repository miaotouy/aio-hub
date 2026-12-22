<!--
  Copyright 2026 miaotouy(Github@miaotouy)
  SPDX-License-Identifier: Apache-2.0
-->
<template>
  <BaseDialog
    :model-value="true"
    :title="review.mode === 'import' ? '确认导入附件' : '预设附件预览'"
    width="620px"
    height="auto"
    :close-on-backdrop-click="false"
    @update:model-value="emit('cancel')"
  >
    <template #content>
      <p v-if="review.replacePreset" class="review-overwrite">
        导入后会替换当前预设的消息、分组和锚点。
      </p>
      <ul class="review-list">
        <li v-for="(row, index) in review.rows" :key="index" class="review-row">
          <div class="review-label">
            <strong>{{ row.assetId }}</strong>
            <span>{{ row.messageLabel }}</span>
          </div>
          <el-select
            v-if="row.choices.length"
            v-model="selections[index]"
            :aria-label="row.messageLabel + '中的附件 ' + row.assetId"
            :placeholder="row.target"
          >
            <el-option
              v-for="(choice, optionIndex) in row.choices"
              :key="optionIndex"
              :label="choice.label"
              :value="optionIndex"
            />
          </el-select>
          <span v-else :class="{ 'is-missing': row.missing }">{{
            row.target
          }}</span>
        </li>
      </ul>
    </template>
    <template #footer>
      <el-button @click="emit('cancel')">取消</el-button>
      <el-button type="primary" :disabled="incomplete" @click="confirm">
        {{
          review.replacePreset
            ? "覆盖预设"
            : review.mode === "import"
              ? "确认导入"
              : "继续"
        }}
      </el-button>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import type { PresetAttachmentReview } from "./usePresetImportExport";

const props = defineProps<{ review: PresetAttachmentReview }>();
const emit = defineEmits<{
  (event: "cancel"): void;
  (event: "confirm", selections: number[]): void;
}>();
const selections = ref<(number | undefined)[]>([]);
watch(
  () => props.review,
  (review) => {
    selections.value = review.rows.map(({ selected }) => selected);
  },
  { immediate: true }
);
const incomplete = computed(() =>
  props.review.rows.some(
    (row, index) =>
      row.choices.length && !row.choices[selections.value[index] ?? -1]
  )
);
function confirm() {
  if (!incomplete.value)
    emit(
      "confirm",
      selections.value.map((selected) => selected ?? -1)
    );
}
</script>

<style scoped>
.review-overwrite {
  margin: 0 0 10px;
  color: var(--el-text-color-regular);
}

.review-list {
  display: grid;
  gap: 8px;
  max-height: min(480px, 60vh);
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
}

.review-row {
  display: grid;
  gap: 6px;
  padding: 10px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 4px;
  background: var(--input-bg);
  color: var(--el-text-color-regular);
  overflow-wrap: anywhere;
}

.review-label {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
}

.review-label span {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.is-missing {
  color: var(--el-color-warning);
}
</style>
