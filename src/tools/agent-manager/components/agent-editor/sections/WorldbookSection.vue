<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { withAgentSettingMetadata } from "../agentEditConfig";
import { inject, computed, markRaw, h, ref } from "vue";
import { ElButton } from "element-plus";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";
import type { SettingItem } from "@/types/settings-renderer";
const editForm = inject<any>("agent-edit-form");
import WorldbookSelector from "@/tools/st-worldbook-manager/components/WorldbookSelector.vue";
const worldbookManagerVisible = inject<any>("worldbook-manager-visible");
editForm.worldbookIds ??= [];
editForm.worldbookSettings ??= { disableRecursion: false, defaultScanDepth: 3 };
const settings = computed<SettingItem[]>(() =>
  withAgentSettingMetadata("memory.worldbooks", [
    {
      id: "worldbook",

      component: markRaw(WorldbookSelector),
      modelPath: "worldbookIds",
      hint: "关联世界书后，当对话中匹配到关键字时，将自动注入相关设定。",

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
            () => "管理世界书"
          ),
      },
      action: "manageWorldbook",
    },
    {
      id: "wbDisableRecursion",

      layout: "inline",
      component: "ElSwitch",
      modelPath: "worldbookSettings.disableRecursion",
      hint: "开启后，世界书条目触发后不再扫描其内容中的关键词",

      groupCollapsible: {
        name: "worldbook-advanced",
        title: "世界书高级设置",
      },
    },
    {
      id: "wbScanDepth",

      component: "SliderWithInput",
      modelPath: "worldbookSettings.defaultScanDepth",
      hint: "扫描深度决定了回溯多少条历史消息进行关键词匹配",

      props: {
        min: 0,
        max: 100,
        step: 1,
        controlsPosition: "right",
      },
      groupCollapsible: {
        name: "worldbook-advanced",
        title: "世界书高级设置",
      },
    },
  ])
);
const renderer = ref<InstanceType<typeof SettingListRenderer>>();
defineExpose({
  revealSetting: (id: string) => renderer.value?.revealSetting(id),
});
</script>
<template>
  <SettingListRenderer
    ref="renderer"
    :items="settings"
    :settings="editForm"
    @update:settings="Object.assign(editForm, $event)"
    @action="worldbookManagerVisible = true"
  />
</template>
<style scoped></style>
