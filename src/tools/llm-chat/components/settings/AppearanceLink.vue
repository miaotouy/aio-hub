<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { useChatAreaContext } from "../../composables/useChatAreaContext";
const { handleEditAgent, currentAgent } = useChatAreaContext();
</script>
<template>
  <el-button
    :disabled="!currentAgent"
    @click="handleEditAgent({ sectionId: 'interaction.appearance' })"
    >编辑角色外观与立绘</el-button
  >
</template>
