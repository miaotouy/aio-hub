<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { useStartupStore } from "@/stores/startupStore";
const startup = useStartupStore();
</script>
<template>
  <div v-if="startup.error" class="startup-settings-notice">
    <el-alert :title="startup.error" type="warning" :closable="false" />
    <div class="notice-actions">
      <el-button
        v-if="startup.hasPendingSave"
        size="small"
        :loading="startup.saving"
        @click="startup.retry"
        >重试保存</el-button
      >
      <el-button
        size="small"
        :disabled="startup.saving || startup.loading"
        @click="startup.reload"
        >重新加载启动项</el-button
      >
    </div>
  </div>
</template>
<style scoped>
.startup-settings-notice {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}
.notice-actions {
  display: flex;
  gap: 8px;
}
</style>
