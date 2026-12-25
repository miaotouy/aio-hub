<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts">
import { withAgentSettingMetadata } from "../agentEditConfig";
import { inject, defineAsyncComponent, computed, markRaw, ref } from "vue";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";
import type { SettingItem } from "@/types/settings-renderer";
import { STREAM_EFFECT_OPTIONS } from "@/shared/rich-text/stream-effects";
import ToolDisplaySelect from "../components/ToolDisplaySelect.vue";

const ChatRegexEditor = defineAsyncComponent(
  () => import("@/tools/llm-chat/components/common/ChatRegexEditor.vue")
);
const LlmThinkRulesEditor = defineAsyncComponent(
  () => import("@/tools/rich-text-renderer/components/LlmThinkRulesEditor.vue")
);
const MarkdownStyleEditor = defineAsyncComponent(
  () =>
    import("@/tools/rich-text-renderer/components/style-editor/MarkdownStyleEditor.vue")
);

const renderer = ref<InstanceType<typeof SettingListRenderer>>();
const displayRenderer = ref<InstanceType<typeof SettingListRenderer>>();
const complexRenderer = ref<InstanceType<typeof SettingListRenderer>>();
defineExpose({
  revealSetting: (id: string) =>
    id.startsWith("toolDisplay.")
      ? displayRenderer.value?.revealSetting(id)
      : ["regexConfig", "llmThinkRules", "richTextStyleOptions"].includes(id)
        ? complexRenderer.value?.revealSetting(id)
        : renderer.value?.revealSetting(id),
});
const editForm = inject<any>("agent-edit-form");

const displaySettings = withAgentSettingMetadata(
  "interaction.rendering",
  (
    [
      ["tool", "选择聊天消息中工具调用详情的默认开合状态。"],
      ["record", "日记和思绪记录可以在书写时展开，完成后收起。"],
      ["failure", "选择工具调用失败时显示的详情或摘要。"],
    ] as const
  ).map(([kind, hint]) => ({
    id: `toolDisplay.${kind}`,
    modelPath: `toolDisplay.${kind}`,
    component: markRaw(ToolDisplaySelect),
    props: { kind, inheritLabel: "跟随全局" },
    hint,
  }))
);

const outputSettings = computed<SettingItem[]>(() =>
  withAgentSettingMetadata("interaction.rendering", [
    {
      id: "streamEffect",

      component: "ElSelect",
      modelPath: "streamEffect",
      options: [
        { label: "跟随全局", value: "inherit" },
        ...STREAM_EFFECT_OPTIONS.map(({ label, value }) => ({ label, value })),
      ],
      hint: "为该智能体的流式回复选择文字动效。跟随全局时使用聊天设置中的样式；动效受全局节点进入动画开关和系统减少动态效果偏好控制。",
    },
    {
      id: "defaultMediaVolume",

      component: "ElSlider",
      modelPath: "interactionConfig.defaultMediaVolume",
      hint: "调节该智能体输出音频（如 BGM）的初始音量百分比。最终音量 = 原始内容音量 * 全局音量 * 智能体音量。",

      props: {
        min: 0,
        max: 100,
        step: 1,
      },
    },
    {
      id: "regexConfig",

      component: markRaw(ChatRegexEditor),
      modelPath: "regexConfig",
      hint: "配置该智能体专属的文本替换规则。支持正则表达式，用于对回复内容进行动态清洗或格式转换。",

      collapsible: {
        title: "点击展开编辑规则",
        name: "regex-editor",
        style: { minHeight: "400px" } as Record<string, string>,
      },
    },
    {
      id: "llmThinkRules",

      component: markRaw(LlmThinkRulesEditor),
      modelPath: "llmThinkRules",
      hint: "配置 LLM 输出中的自定义思考过程识别规则，用于在对话中折叠显示思考内容。",

      collapsible: {
        title: "点击展开编辑思考块规则",
        name: "think-rules-editor",
      },
    },
    {
      id: "richTextStyleOptions",

      component: markRaw(MarkdownStyleEditor),
      modelPath: "richTextStyleOptions",
      props: { scope: "agent", agent: editForm },
      hint: "自定义该智能体回复内容的 Markdown 渲染样式（如粗体颜色、发光效果等）。",

      collapsible: {
        title: "点击展开编辑样式",
        name: "style-editor",
        style: { height: "600px" } as Record<string, string>,
        useLoading: true,
      },
    },
  ])
);
</script>

<template>
  <div class="agent-section">
    <h3>工具与记录展示</h3>
    <SettingListRenderer
      ref="displayRenderer"
      :items="displaySettings"
      :settings="editForm"
      @update:settings="Object.assign(editForm, $event)"
    />
    <h3>基础展示</h3>
    <SettingListRenderer
      ref="renderer"
      :items="outputSettings.slice(0, 2)"
      :settings="editForm"
      @update:settings="Object.assign(editForm, $event)"
    />
    <h3>文本处理与样式</h3>
    <SettingListRenderer
      ref="complexRenderer"
      :items="outputSettings.slice(2)"
      :settings="editForm"
      @update:settings="Object.assign(editForm, $event)"
    />
  </div>
</template>

<style scoped>
h3 {
  font-size: 14px;
  margin: 0 0 20px;
}
h3:not(:first-child) {
  margin-top: 28px;
}
</style>
