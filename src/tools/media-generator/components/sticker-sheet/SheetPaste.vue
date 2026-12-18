<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref, computed } from "vue";
const props = defineProps<{
  current: number;
  names: (string | undefined)[];
  selected?: boolean[];
}>();
const emit = defineEmits<{
  paste: [entries: { index: number; name: string }[]];
}>();
const visible = ref(false),
  text = ref(""),
  fromCurrent = ref(false),
  onlySelected = ref(false);
const list = computed(() =>
  text.value
    .split(/[\n\r\t、,，]+/)
    .map((n) => n.trim())
    .filter(Boolean)
);
const slots = computed(() =>
  props.names
    .map((_, i) => i)
    .filter(
      (i) =>
        (!fromCurrent.value || i >= props.current) &&
        (!onlySelected.value || props.selected?.[i])
    )
);
const entries = computed(() =>
  slots.value
    .slice(0, list.value.length)
    .map((index, i) => ({ index, name: list.value[i] }))
);
const overwrite = computed(
  () => entries.value.filter((e) => props.names[e.index]?.trim()).length
);
function apply() {
  emit("paste", entries.value);
  visible.value = false;
  text.value = "";
}
</script>
<template>
  <el-popover
    v-model:visible="visible"
    trigger="click"
    :width="310"
    placement="top"
  >
    <template #reference
      ><el-button link type="primary">粘贴名称</el-button></template
    >
    <div class="paste">
      <textarea
        v-model="text"
        rows="4"
        placeholder="每行一个名称，也可用逗号、顿号或制表符分隔"
      />
      <div>
        <label
          ><input type="radio" v-model="fromCurrent" :value="false" />从第 1
          格</label
        ><label
          ><input type="radio" v-model="fromCurrent" :value="true" />从当前第
          {{ current + 1 }} 格</label
        >
      </div>
      <label v-if="selected"
        ><input type="checkbox" v-model="onlySelected" />仅填已选格</label
      >
      <span
        >共 {{ list.length }} 个，填入 {{ entries.length }} 格<span
          v-if="entries.length"
          >（{{ entries.map((e) => e.index + 1).join("、") }}）</span
        ></span
      >
      <strong v-if="overwrite || list.length > entries.length"
        >覆盖 {{ overwrite }} 格，忽略末尾
        {{ list.length - entries.length }} 个</strong
      >
      <el-button type="primary" :disabled="!entries.length" @click="apply"
        >确认填入</el-button
      >
    </div></el-popover
  >
</template>
<style scoped>
.paste {
  display: grid;
  gap: 8px;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.paste textarea {
  background: var(--input-bg);
  border: 1px solid var(--border-color);
  color: var(--text-color);
  padding: 8px;
  resize: vertical;
}
.paste strong {
  color: var(--el-color-warning);
}
</style>
