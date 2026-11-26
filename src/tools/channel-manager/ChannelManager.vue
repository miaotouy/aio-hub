<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, defineAsyncComponent } from "vue";
import { useRoute, useRouter } from "vue-router";
import { channelTabs, isChannelTab, type ChannelTab } from "./navigation";

const route = useRoute();
const router = useRouter();
const activeTab = computed(() =>
  isChannelTab(route.query.tab) ? route.query.tab : channelTabs[0].id
);
const editors = {
  "llm-service": defineAsyncComponent(
    () => import("@/views/Settings/llm-service/LlmServiceSettings.vue")
  ),
  "ocr-service": defineAsyncComponent(
    () => import("@/views/Settings/ocr-service/OcrServiceSettings.vue")
  ),
  "model-metadata": defineAsyncComponent(
    () => import("@/views/Settings/model-metadata/ModelMetadataSettings.vue")
  ),
} satisfies Record<ChannelTab, ReturnType<typeof defineAsyncComponent>>;

function selectTab(tab: string | number) {
  if (isChannelTab(tab)) {
    void router.replace({
      query: { ...route.query, tab, profileId: undefined },
    });
  }
}
</script>

<template>
  <el-tabs
    class="channel-manager"
    :model-value="activeTab"
    @update:model-value="selectTab"
  >
    <el-tab-pane
      v-for="{ id, label } in channelTabs"
      :key="id"
      :name="id"
      :label="label"
      lazy
    >
      <component :is="editors[id]" />
    </el-tab-pane>
  </el-tabs>
</template>

<style scoped>
.channel-manager {
  height: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 0 16px 16px;
  display: flex;
  flex-direction: column;
  background: var(--bg-color);
}
.channel-manager > :deep(.el-tabs__content) {
  flex: 1;
  min-height: 0;
}
.channel-manager > :deep(.el-tabs__content > .el-tab-pane) {
  height: 100%;
  display: flex;
  flex-direction: column;
  container: settings-content / inline-size;
}
.channel-manager > :deep(.el-tabs__content > .el-tab-pane > *) {
  flex: 1;
  min-width: 0;
  min-height: 0;
}
</style>
