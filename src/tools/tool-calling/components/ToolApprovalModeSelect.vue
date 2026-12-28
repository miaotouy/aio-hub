<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<script setup lang="ts">
import { ElMessageBox, ElOption, ElSelect } from "element-plus";
import type { ToolCallConfig } from "@/shared/agents/types";

type ApprovalConfig = Pick<ToolCallConfig, "mode" | "approveAll">;
const props = defineProps<{ config: ApprovalConfig; disabled?: boolean }>();
const emit = defineEmits<{ change: [value: Required<ApprovalConfig>] }>();
async function choose(value: "auto" | "manual" | "skip") {
  const config = props.config;
  if (value === "skip") {
    const confirmed = await ElMessageBox.confirm(
      "当前角色已获授权的工具将跳过人工和 AI 审批，包括文件访问、运行脚本与进程逐次确认。底层禁止规则仍然有效。已受理的调用沿用原设置。",
      "切换到「不审批」？",
      {
        type: "warning",
        confirmButtonText: "切换到不审批",
        cancelButtonText: "取消",
        lockScroll: false,
      }
    ).then(
      () => true,
      () => false
    );
    if (!confirmed || props.config !== config) return;
  }
  emit("change", {
    mode: value === "skip" ? config.mode : value,
    approveAll: value === "skip",
  });
}
</script>
<template>
  <ElSelect
    class="tool-approval-mode"
    size="small"
    aria-label="工具审批模式"
    :disabled="disabled"
    :model-value="config.approveAll ? 'skip' : config.mode"
    @change="choose"
  >
    <ElOption label="手动" value="manual" />
    <ElOption label="规则自动" value="auto" />
    <ElOption label="不审批" value="skip" />
  </ElSelect>
</template>
<style scoped>
.tool-approval-mode {
  width: 102px;
  flex: none;
}
</style>
