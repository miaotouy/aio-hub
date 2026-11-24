<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import LazyPanelHost from "@/components/common/LazyPanelHost.vue";
import { useBackgroundTaskCenter } from "../composables/useBackgroundTaskCenter";
const { isTaskCenterOpen } = useBackgroundTaskCenter();
const loadTaskCenter = () =>
  import("@/tools/sub-agent/components/BackgroundTaskCenter.vue");
</script>
<template>
  <LazyPanelHost
    :open="isTaskCenterOpen"
    :loader="loadTaskCenter"
    title="任务与子智能体中心"
    v-model="isTaskCenterOpen"
    @close="isTaskCenterOpen = false"
  />
</template>
