<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { withAgentSettingMetadata } from "../agentEditConfig";
import { inject, computed, h } from "vue";
import { ElButton } from "element-plus";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";
import type { SettingItem } from "@/types/settings-renderer";
const editForm = inject<any>("agent-edit-form");
import { useUserProfileStore } from "@/tools/llm-chat/stores/userProfileStore";
const userProfileStore = useUserProfileStore();
const userProfileDialogVisible = inject<any>("user-profile-dialog-visible");
const settings = computed<SettingItem[]>(() =>
  withAgentSettingMetadata("character.identity", [
    {
      id: "userProfile",

      component: "ElSelect",
      modelPath: "userProfileId",
      hint: "如果设置，则覆盖全局默认的用户档案",

      props: {
        placeholder: "选择用户档案（可选）",
        clearable: true,
        style: { width: "100%" },
      },
      options: () => [
        { label: "无（使用全局设置）", value: "" },
        ...userProfileStore.enabledProfiles.map((p) => ({
          label: p.name,
          value: p.id,
        })),
      ],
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
            () => "管理用户档案"
          ),
      },
      action: "manageUserProfile",
    },
  ])
);
</script>
<template>
  <SettingListRenderer
    :items="settings"
    :settings="editForm"
    @update:settings="Object.assign(editForm, $event)"
    @action="userProfileDialogVisible = true"
  />
</template>
<style scoped></style>
