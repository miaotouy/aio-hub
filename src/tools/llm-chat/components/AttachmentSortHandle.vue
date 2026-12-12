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

<script setup lang="ts">
import { GripVertical } from "lucide-vue-next";
defineProps<{ index: number }>();
</script>

<template>
  <div class="sort-handle" @contextmenu.prevent>
    <span><GripVertical :size="14" />{{ index + 1 }}</span>
  </div>
</template>

<style scoped>
.sort-handle {
  position: absolute;
  inset: 0;
  z-index: 1;
  cursor: grab;
  touch-action: none;
  user-select: none;
  border-radius: 8px;
  border: 1px solid var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 10%, transparent);
}

.sort-handle:active {
  cursor: grabbing;
}

.sort-handle span {
  display: inline-flex;
  align-items: center;
  padding: 2px 5px 2px 1px;
  background: var(--el-color-primary);
  color: var(--el-color-white);
  font-size: 12px;
  border-radius: 6px 0 6px 0;
}
</style>
