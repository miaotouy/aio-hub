<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { withAgentSettingMetadata } from "../agentEditConfig";
import { inject, computed, markRaw, h, ref, defineAsyncComponent } from "vue";
import { ElButton } from "element-plus";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";
import type { SettingItem } from "@/types/settings-renderer";
const editForm = inject<any>("agent-edit-form");
import QuickActionSelector from "@/tools/llm-chat/components/quick-action/QuickActionSelector.vue";
const QuickActionManagerDialog = defineAsyncComponent(
  () =>
    import("@/tools/llm-chat/components/quick-action/QuickActionManagerDialog.vue")
);
const quickActionManagerVisible = ref(false);
editForm.quickActionSetIds ??= [];
const settings = computed<SettingItem[]>(() =>
  withAgentSettingMetadata("interaction.actions", [
    {
      id: "quickActionSetIds",

      component: markRaw(QuickActionSelector),
      modelPath: "quickActionSetIds",
      hint: "关联的快捷操作组将在此智能体激活时显示在输入框工具栏。",

      slots: {
        append: () =>
          h(
            ElButton,
            {
              type: "primary",
              link: true,
              style: {
                fontSize: "12px",
                whiteSpace: "nowrap",
                width: "auto",
                height: "auto",
                padding: "4px 8px",
                minWidth: "unset",
              },
            },
            () => "管理快捷操作"
          ),
      },
      action: "manageQuickAction",
    },
    {
      id: "sendButtonCreateBranch",

      layout: "inline",
      component: "ElSwitch",
      modelPath: "interactionConfig.sendButtonCreateBranch",
      hint: "开启后，点击消息中由 LLM 生成的交互按钮（如 RPG 选项）时，将从<strong>该消息下方创建新分支</strong>，而不是追加到对话末尾。这允许你随时回到原处尝试不同的选项。",
    },
  ])
);
</script>
<template>
  <div>
    <SettingListRenderer
      :items="settings"
      :settings="editForm"
      @update:settings="Object.assign(editForm, $event)"
      @action="quickActionManagerVisible = true"
    /><QuickActionManagerDialog v-model:visible="quickActionManagerVisible" />
  </div>
</template>
<style scoped></style>
