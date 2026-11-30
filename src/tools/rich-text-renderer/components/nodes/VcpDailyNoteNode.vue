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

<template>
  <div class="vcp-daily-note-container">
    <button
      type="button"
      class="vcp-daily-note-header inline-summary"
      :aria-expanded="!isCollapsed"
      @click="isCollapsed = !isCollapsed"
    >
      <ChevronRight class="summary-chevron" :size="16" aria-hidden="true" />
      <BookOpen :size="14" aria-hidden="true" />
      <span>日记记录</span>
      <template v-if="!closed">
        <Loader2 class="spinning" :size="12" aria-hidden="true" />
        <span>记录中</span>
      </template>
    </button>
    <div v-show="!isCollapsed" class="vcp-daily-note-content inline-details">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { useRendererNodeState } from "../../composables/useRendererViewState";
import { BookOpen, Loader2, ChevronRight } from "lucide-vue-next";

const props = defineProps<{
  nodeId: string;
  closed: boolean;
}>();

const viewState = useRendererNodeState(() => props.nodeId, "daily-note");
const isCollapsed = viewState.ref("isCollapsed", false);
</script>

<style scoped src="./inlineDisclosure.css"></style>
<style scoped>
.vcp-daily-note-header {
  width: 100%;
}
</style>
