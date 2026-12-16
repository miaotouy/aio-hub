<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import {
  Edit,
  Delete,
  Download,
  CopyDocument,
  DocumentCopy,
  FolderOpened,
  Files,
  Refresh,
} from "@element-plus/icons-vue";
import type { AgentManagementAction } from "../../composables/useAgentManagementActions";

defineProps<{ refreshing: boolean; hasUpdate?: boolean }>();

const items = [
  { command: "edit", label: "编辑", icon: Edit },
  { command: "duplicate", label: "创建副本", icon: CopyDocument },
  { command: "templates", label: "与内置模板对照…", icon: Files },
  { command: "upgrade", label: "覆盖配置升级…", icon: Refresh },
  { command: "refresh", label: "从配置文件刷新", icon: Refresh },
  {
    command: "copy-json",
    label: "复制为 JSON",
    icon: DocumentCopy,
    divided: true,
  },
  { command: "copy-yaml", label: "复制为 YAML", icon: DocumentCopy },
  { command: "export", label: "导出…", icon: Download, divided: true },
  { command: "open-directory", label: "打开目录", icon: FolderOpened },
  { command: "delete", label: "删除", icon: Delete, divided: true },
] satisfies {
  command: AgentManagementAction;
  label: string;
  icon: typeof Edit;
  divided?: boolean;
}[];
</script>

<template>
  <el-dropdown-menu>
    <slot />
    <el-dropdown-item
      v-for="item in items"
      :key="item.command"
      :command="item.command"
      :divided="item.divided || (item.command === 'edit' && !!$slots.default)"
      :disabled="item.command === 'refresh' && refreshing"
      :class="{ 'delete-action': item.command === 'delete' }"
    >
      <el-icon><component :is="item.icon" /></el-icon>
      {{
        item.command === "templates" && hasUpdate ? "查看模板更新…" : item.label
      }}
    </el-dropdown-item>
  </el-dropdown-menu>
</template>

<style scoped>
.delete-action,
.delete-action:hover,
.delete-action:focus {
  color: var(--el-color-danger);
}
</style>
