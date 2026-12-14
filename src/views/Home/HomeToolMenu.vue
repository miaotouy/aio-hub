<!-- Copyright 2025-2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<template>
  <el-dropdown
    :persistent="false"
    trigger="contextmenu"
    @command="(command: string) => emit('command', command)"
  >
    <slot />
    <template #dropdown>
      <el-dropdown-menu>
        <el-dropdown-item v-if="detached" command="cancel"
          >取消分离</el-dropdown-item
        >
        <el-dropdown-item v-else command="detach"
          >在新窗口中打开</el-dropdown-item
        >
        <slot name="actions" />
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>

<script setup lang="ts">
defineProps<{ detached: boolean }>();
const emit = defineEmits<{ command: [command: string] }>();
</script>
