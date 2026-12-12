<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts" generic="T">
import { ElDropdownItem } from "element-plus";
const props = defineProps<{ items: T[]; index: number }>();
const emit = defineEmits<{ reorder: [items: T[]]; sort: [] }>();
function move(delta: number) {
  const ordered = [...props.items];
  ordered.splice(props.index + delta, 0, ...ordered.splice(props.index, 1));
  emit("reorder", ordered);
}
</script>

<template>
  <template v-if="items.length > 1">
    <ElDropdownItem divided :disabled="index === 0" @click="move(-1)"
      >前移</ElDropdownItem
    >
    <ElDropdownItem :disabled="index === items.length - 1" @click="move(1)"
      >后移</ElDropdownItem
    >
    <ElDropdownItem @click="emit('sort')">拖拽排序</ElDropdownItem>
  </template>
</template>
