<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import type { PresetChange } from "../../services/presetDifferences";
import AgentPresetDiffRow from "./AgentPresetDiffRow.vue";
const props = defineProps<{
  rows: PresetChange[];
  disabled: boolean;
  instructions: boolean;
}>();
const selected = defineModel<number[]>({ required: true });
const onlyChanges = ref(true);
const count = computed(() => props.rows.filter((r) => r.changes.length).length);
</script>
<template>
  <div class="comparison">
    <div class="bar">
      <span
        >{{ count ? `${count} 项差异` : "内容相同"
        }}<template v-if="instructions && selected.length">
          · 已选 {{ selected.length }} 条</template
        ></span
      >
      <el-checkbox v-model="onlyChanges">只看差异</el-checkbox>
    </div>
    <el-checkbox-group
      v-model="selected"
      class="rows"
      :aria-label="instructions ? '角色指令' : '开局'"
    >
      <div v-if="!count && onlyChanges" class="empty">
        当前内容与模板一致。取消「只看差异」可查看全部条目。
      </div>
      <AgentPresetDiffRow
        v-for="(row, i) in rows"
        v-show="!onlyChanges || row.changes.length"
        :key="i"
        :row="row"
        mode="compare"
        :class="{ chosen: instructions && selected.includes(i) }"
      >
        <el-checkbox
          v-if="instructions && row.action"
          :value="i"
          :disabled="disabled"
          :aria-label="`${row.action}${row.next?.name}`"
          >{{ row.action }}</el-checkbox
        >
      </AgentPresetDiffRow>
    </el-checkbox-group>
  </div>
</template>
<style scoped>
.comparison {
  font-size: 14px;
}
.bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  color: var(--text-color-secondary);
}
.rows {
  font-size: 14px;
  height: clamp(200px, 37vh, 460px);
  overflow: auto;
  scrollbar-gutter: stable;
  background: var(--card-bg);
  border: 1px solid var(--border-color);
  border-radius: 10px;
}
.chosen {
  background: color-mix(in srgb, var(--primary-color) 9%, transparent);
  box-shadow: inset 3px 0 var(--primary-color);
}
.empty {
  padding: 28px 12px;
  text-align: center;
  color: var(--text-color-secondary);
}
</style>
