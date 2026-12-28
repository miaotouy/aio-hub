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
  <div class="export-options">
    <div class="options-section">
      <div class="section-title">导出格式</div>
      <el-radio-group
        v-model="format"
        class="format-group separated-group"
        size="small"
      >
        <el-radio-button value="markdown">Markdown</el-radio-button>
        <el-radio-button value="text" title="纯文本">TXT</el-radio-button>
        <el-radio-button value="json">JSON</el-radio-button>
        <el-radio-button v-if="isSession" value="backup"
          >备份 JSON</el-radio-button
        >
        <el-radio-button value="raw">Raw (JSON)</el-radio-button>
      </el-radio-group>
    </div>

    <p v-if="format === 'backup'" class="option-hint">
      完整备份会话的所有分支、角色和思考内容，可用于恢复会话。
    </p>
    <MessageRangePanel
      v-else
      :selection="selection"
      :body-only="dialogueOnly"
      :pipeline="pipelineActive"
      compact
    />

    <div v-if="isReading" class="options-section reading-section">
      <div class="section-title">消息内容</div>
      <el-checkbox v-model="bodyOnly">仅对话正文</el-checkbox>
      <template v-if="bodyOnly">
        <el-checkbox v-model="includeSpeaker">保留说话人</el-checkbox>
        <span class="option-hint"
          >只保留用户和助手的发言，跳过思考和工具调用</span
        >
      </template>
      <template v-else>
        <el-checkbox
          v-if="format === 'markdown'"
          v-model="convertHtmlToMarkdown"
          >HTML 转 Markdown</el-checkbox
        >
        <span
          v-if="
            useContextPipeline && (format === 'text' || convertHtmlToMarkdown)
          "
          class="option-hint"
          >处理后内容的阅读版</span
        >
        <span v-else-if="format === 'text'" class="option-hint"
          >保留段落、代码和链接</span
        >
      </template>
    </div>

    <div
      v-if="isReading && !dialogueOnly && !pipelineActive"
      class="options-section steps-section"
    >
      <div class="section-title">无正文步骤</div>
      <el-radio-group
        v-model="activeMode"
        aria-label="无正文步骤"
        class="format-group separated-group"
        size="small"
      >
        <el-radio-button value="full">逐条保留</el-radio-button>
        <el-radio-button v-if="format === 'markdown'" value="fold"
          >合并折叠</el-radio-button
        >
        <el-radio-button value="summary">仅留摘要</el-radio-button>
        <el-radio-button value="omit">省略</el-radio-button>
      </el-radio-group>
      <div class="option-hint" aria-live="polite">
        {{ stepHints[activeMode] }}
      </div>
    </div>
    <div v-if="!dialogueOnly && format !== 'backup'" class="options-section">
      <div class="section-title">包含内容</div>
      <div class="options-grid">
        <template
          v-if="
            !pipelineActive &&
            format !== 'raw' &&
            !(isSession && format === 'json')
          "
        >
          <template v-if="!isSession">
            <el-checkbox v-model="includePreset" class="option-checkbox">
              <span class="option-label">
                智能体预设消息
                <span v-if="presetCount > 0" class="option-hint"
                  >（{{ presetCount }} 条）</span
                >
              </span>
            </el-checkbox>

            <el-checkbox
              v-model="mergePresetIntoMessages"
              class="option-checkbox"
              :disabled="!includePreset || useContextPipeline"
            >
              <span class="option-label"> 合并预设到消息列表 </span>
            </el-checkbox>
          </template>

          <el-checkbox v-model="includeUserProfile" class="option-checkbox">
            <span class="option-label">用户档案信息</span>
          </el-checkbox>

          <el-checkbox v-model="includeAgentInfo" class="option-checkbox">
            <span class="option-label">智能体信息</span>
          </el-checkbox>

          <el-checkbox v-model="includeModelInfo" class="option-checkbox">
            <span class="option-label">模型信息</span>
          </el-checkbox>

          <el-checkbox v-model="includeTokenUsage" class="option-checkbox">
            <span class="option-label">Token 用量</span>
          </el-checkbox>

          <el-checkbox v-model="includeAttachments" class="option-checkbox">
            <span class="option-label">附件信息</span>
          </el-checkbox>

          <el-checkbox v-model="includeErrors" class="option-checkbox">
            <span class="option-label">错误信息</span>
          </el-checkbox>
        </template>
        <el-checkbox v-model="includeReasoning" class="option-checkbox"
          >思考内容</el-checkbox
        >
        <el-checkbox
          v-if="!isSession && format !== 'raw'"
          v-model="useContextPipeline"
          class="option-checkbox pipeline-option"
        >
          <span class="option-label">
            使用上下文管道处理
            <el-tooltip
              content="将导出经过宏解析、世界书注入、Token 裁剪等处理后的真实 Payload 内容"
              placement="top"
              :show-after="300"
            >
              <span class="option-hint"> (真实 Payload) </span>
            </el-tooltip>
          </span>
        </el-checkbox>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import {
  ElTooltip,
  ElCheckbox,
  ElRadioGroup,
  ElRadioButton,
} from "element-plus";

import { readingStepMode, type StepMode } from "@/shared/chat/export-roles";
import MessageRangePanel from "../screenshot/MessageRangePanel.vue";
import type { MessageSelection } from "../screenshot/useMessageSelection";

interface Props {
  isSession?: boolean;
  presetCount?: number;
  selection: MessageSelection;
}

withDefaults(defineProps<Props>(), {
  isSession: false,
  presetCount: 0,
});

const format = defineModel<"markdown" | "text" | "json" | "backup" | "raw">(
  "format",
  {
    required: true,
  }
);
const convertHtmlToMarkdown = defineModel<boolean>("convertHtmlToMarkdown", {
  default: true,
});
const includeUserProfile = defineModel<boolean>("includeUserProfile", {
  default: true,
});
const includeAgentInfo = defineModel<boolean>("includeAgentInfo", {
  default: true,
});
const includeModelInfo = defineModel<boolean>("includeModelInfo", {
  default: true,
});
const includeTokenUsage = defineModel<boolean>("includeTokenUsage", {
  default: true,
});
const includeAttachments = defineModel<boolean>("includeAttachments", {
  default: true,
});
const includeReasoning = defineModel<boolean>("includeReasoning", {
  default: true,
});
const includeErrors = defineModel<boolean>("includeErrors", { default: true });
const useContextPipeline = defineModel<boolean>("useContextPipeline", {
  default: false,
});

const bodyOnly = defineModel<boolean>("bodyOnly", { default: false });
const includeSpeaker = defineModel<boolean>("includeSpeaker", {
  default: false,
});
const stepMode = defineModel<StepMode>("stepMode", { default: "fold" });
const activeMode = computed({
  get: () => readingStepMode(stepMode.value, format.value === "text"),
  set: (mode: StepMode) => {
    stepMode.value = mode;
  },
});
const stepHints = {
  full: "按原顺序逐条列出所选的思考、工具调用和回执。",
  fold: "连续步骤合为一行，点击展开。复制和保存都包含明细。",
  summary: "仅保留一行摘要，去掉组内的思考、参数和回执。",
  omit: "跳过整组步骤，保留正文、附件和异常消息。",
};
const isReading = computed(
  () => format.value === "markdown" || format.value === "text"
);
const dialogueOnly = computed(() => isReading.value && bodyOnly.value);
const pipelineActive = computed(
  () =>
    useContextPipeline.value && !dialogueOnly.value && format.value !== "raw"
);

// 仅 Branch 模式使用的选项
const includePreset = defineModel<boolean>("includePreset", { default: false });
const mergePresetIntoMessages = defineModel<boolean>(
  "mergePresetIntoMessages",
  { default: true }
);
</script>

<style scoped>
.export-options {
  flex-shrink: 0;
  padding: 12px;
  background-color: var(--container-bg);
  border-radius: 8px;
  border: var(--border-width) solid var(--border-color);
}

.options-section {
  margin-bottom: 12px;
}

.options-section:last-child {
  margin-bottom: 0;
}

.section-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-color);
  margin-bottom: 8px;
}

.reading-section {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
}
.reading-section .section-title {
  margin-bottom: 0;
}
.reading-section :deep(.el-checkbox),
.options-grid :deep(.el-checkbox) {
  margin: 0;
  height: 26px;
}
.format-group {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.format-group :deep(.el-radio-button__inner) {
  padding-inline: 7px;
}

.steps-section .option-hint {
  margin-top: 6px;
  line-height: 1.5;
}
.options-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(162px, 1fr));
  gap: 4px 8px;
}

.pipeline-option {
  grid-column: 1 / -1;
}

.option-checkbox {
  display: flex;
  align-items: center;
}

.option-label {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  font-size: 13px;
}

.option-hint {
  color: var(--text-color-light);
  font-size: 12px;
}
</style>
