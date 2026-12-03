<script setup lang="ts">
import { useId } from "vue";
import {
  listAdaptersForOperation,
  type LlmAdapterId,
  type LlmOperation,
  type ModelProtocolPreferences,
} from "@aiohub/llm-core";
import { getAdapterLabel, OPERATION_LABELS } from "@/config/llm-routing";

const props = withDefaults(
  defineProps<{
    modelValue?: ModelProtocolPreferences;
    operations?: LlmOperation[];
  }>(),
  { operations: () => ["chat"] }
);

const emit = defineEmits<{
  (event: "update:modelValue", value: ModelProtocolPreferences): void;
}>();
const idPrefix = useId();

function update(operation: LlmOperation, adapters: LlmAdapterId[]) {
  emit("update:modelValue", {
    ...props.modelValue,
    [operation]: [...adapters],
  });
}
</script>

<template>
  <div class="protocol-preferences">
    <div
      v-for="operation in operations"
      :key="operation"
      class="preference-row"
    >
      <label :for="`${idPrefix}-protocol-preference-${operation}`"
        >{{ OPERATION_LABELS[operation] }}协议偏好</label
      >
      <el-select
        :id="`${idPrefix}-protocol-preference-${operation}`"
        :model-value="modelValue?.[operation] ?? []"
        multiple
        clearable
        placeholder="选择优先使用的协议"
        :aria-label="`${OPERATION_LABELS[operation]}协议偏好`"
        @update:model-value="
          (value: LlmAdapterId[]) => update(operation, value)
        "
      >
        <el-option
          v-for="adapter in listAdaptersForOperation(operation)"
          :key="adapter"
          :label="getAdapterLabel(adapter)"
          :value="adapter"
        />
      </el-select>
      <div v-if="modelValue?.[operation]?.length" class="preference-order">
        {{ modelValue[operation]!.map(getAdapterLabel).join(" → ") }}
      </div>
    </div>
    <p class="preference-hint">
      按选择顺序优先使用聚合渠道声明支持的协议。清空后按服务商声明和渠道默认设置选择；单独固定的协议优先。
    </p>
  </div>
</template>

<style scoped>
.protocol-preferences,
.preference-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}
.protocol-preferences {
  gap: 12px;
}
.preference-row label {
  color: var(--el-text-color-regular);
  font-size: 13px;
}
.preference-order,
.preference-hint {
  margin: 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
</style>
