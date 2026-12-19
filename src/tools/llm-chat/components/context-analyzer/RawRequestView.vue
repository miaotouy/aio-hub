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

<template>
  <div class="raw-request-view">
    <ToolDeliverySummary
      v-if="contextData.toolDelivery || contextData.presetConditionSkips?.length"
      :delivery="contextData.toolDelivery"
      :preset-condition-skips="contextData.presetConditionSkips"
      :preset-tool-warnings="contextData.presetToolWarnings"
    />
    <DocumentViewer
      :content="formattedJson"
      :file-name="dynamicFileName"
      file-type-hint="application/json"
      editor-type="codemirror"
      show-engine-switch
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import DocumentViewer from "@/components/common/DocumentViewer.vue";
import { omitNativeToolParameters } from "@/llm-apis/tool-parameters";
import ToolDeliverySummary from "./ToolDeliverySummary.vue";
import type { ContextPreviewData } from "../../../../shared/chat/context";

const props = defineProps<{
  contextData: ContextPreviewData;
}>();

const dynamicFileName = computed(() => {
  // 优先使用目标消息的时间戳，否则使用当前时间
  const now = props.contextData.targetTimestamp
    ? new Date(props.contextData.targetTimestamp)
    : new Date();

  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  const seconds = String(now.getSeconds()).padStart(2, "0");
  const timestamp = `${year}-${month}-${day}T${hours}-${minutes}-${seconds}`;
  return `原始 API 请求预览_${timestamp}.json`;
});

// 将上下文数据转换为 API 请求格式的 JSON
const formattedJson = computed(() => {
  // 过滤掉内部元数据，只保留会影响请求构建/状态回放的字段
  const cleanMessages = props.contextData.finalMessages.map((message) => {
    const cleanMessage: Record<string, any> = {
      role: message.role,
      content: message.content,
    };

    if (message.reasoningContent) {
      cleanMessage.reasoningContent = message.reasoningContent;
    }
    if (message.reasoningArtifacts?.length) {
      cleanMessage.reasoningArtifacts = message.reasoningArtifacts;
    }
    if (message.reasoningArtifactsDropped) {
      cleanMessage.reasoningArtifactsDropped = true;
    }

    return cleanMessage;
  });

  // 模拟请求构建器的逻辑，过滤掉内部控制参数，但展开并保留自定义参数
  const internalKeys = [
    "contextManagement",
    "contextPostProcessing",
    "contextCompression",
    "enabledParameters",
    "custom", // 容器本身过滤，内容展开
  ];

  const filteredParams: Record<string, any> = {};
  const rawParams = props.contextData.parameters || {};

  // 1. 处理普通参数和未知自定义参数
  for (const [key, value] of Object.entries(rawParams)) {
    if (!internalKeys.includes(key) && value !== undefined) {
      filteredParams[key] = value;
    }
  }

  // 2. 展开 custom.params 中的参数 (如果启用)
  const customConfig = rawParams.custom as any;
  if (customConfig?.enabled && customConfig.params) {
    for (const [key, value] of Object.entries(customConfig.params)) {
      if (!internalKeys.includes(key) && value !== undefined) {
        filteredParams[key] = value;
      }
    }
  }

  const requestBody: Record<string, any> = {
    model: props.contextData.agentInfo.modelId,
    ...(props.contextData.toolDelivery
      ? omitNativeToolParameters(filteredParams)
      : filteredParams),
    messages: props.contextData.nativeRequestMessages ?? cleanMessages,
  };

  // This view shows normalized messages and declarations. The wire encoding is adapter-specific.
  const declarations = props.contextData.nativeToolDeclarations;
  if (declarations)
    requestBody.tools = declarations.length ? declarations : undefined;

  // 注意：不再单独添加 system 字段
  // finalMessages 已经包含了所有处理后的消息（包括 system 角色）
  // 这是经过上下文后处理管道处理后的最终消息列表

  // 格式化为带缩进的 JSON
  return JSON.stringify(requestBody, null, 2);
});
</script>

<style scoped>
.raw-request-view {
  height: 100%;
  width: 100%;
  padding: 10px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
}
.raw-request-view :deep(.document-viewer) {
  flex: 1;
  min-height: 0;
}
</style>
