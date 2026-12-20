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
    <div
      v-if="!isSession"
      class="options-section"
      :class="{ 'is-disabled': pipelineActive }"
    >
      <div class="section-title">
        导出范围
        <el-tooltip
          v-if="pipelineActive"
          content="真实 Payload 模式下由管道自动管理上下文窗口，不支持手动选择范围"
          placement="top"
          :show-after="300"
        >
          <span class="option-hint"> (已由管道接管) </span>
        </el-tooltip>
      </div>
      <div class="range-selector">
        <div class="range-inputs">
          <el-input-number
            v-model="range[0]"
            :min="1"
            :max="range[1]"
            size="small"
            controls-position="right"
            :disabled="pipelineActive"
          />
          <span class="range-separator">至</span>
          <el-input-number
            v-model="range[1]"
            :min="range[0]"
            :max="maxRange"
            size="small"
            controls-position="right"
            :disabled="pipelineActive"
          />
          <span class="range-total">/ 共 {{ maxRange }} 条</span>
        </div>
        <el-slider
          v-model="range"
          range
          :min="1"
          :max="maxRange"
          :step="1"
          :show-tooltip="true"
          class="range-slider"
          :disabled="pipelineActive"
        />
      </div>
    </div>

    <div class="options-section roles-section">
      <div class="section-title">消息角色</div>
      <span v-if="format === 'backup'" class="option-hint"
        >备份将保留全部角色</span
      >
      <div v-else class="role-toggles" role="group" aria-label="导出消息角色">
        <el-tooltip
          v-for="item in visibleRoles"
          :key="item.role"
          :content="item.label"
          placement="top"
          :show-after="500"
        >
          <button
            type="button"
            class="role-toggle"
            :class="{ 'is-active': roles.includes(item.role) }"
            :aria-label="item.label"
            :aria-pressed="roles.includes(item.role)"
            @click="toggleRole(item.role)"
          >
            <component :is="item.icon" :size="18" aria-hidden="true" />
          </button>
        </el-tooltip>
      </div>
    </div>

    <div v-if="!dialogueOnly" class="options-section">
      <div class="section-title">包含内容</div>
      <div class="options-grid">
        <template v-if="!isSession">
          <el-checkbox
            v-model="includePreset"
            class="option-checkbox"
            :disabled="pipelineActive"
          >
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

        <el-checkbox
          :model-value="format === 'backup' || includeReasoning"
          @update:model-value="includeReasoning = !!$event"
          class="option-checkbox"
          :disabled="format === 'backup'"
        >
          <span class="option-label"
            >思考内容{{ format === "backup" ? "（完整保留）" : "" }}</span
          >
        </el-checkbox>

        <el-checkbox v-model="includeErrors" class="option-checkbox">
          <span class="option-label">错误信息</span>
        </el-checkbox>

        <el-checkbox
          v-if="!isSession"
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
  ElSlider,
  ElInputNumber,
} from "element-plus";

import { UserRound, Bot, Settings2, Wrench } from "lucide-vue-next";
import type { MessageRole } from "../../../../shared/chat/types/common";
import {
  EXPORT_MESSAGE_ROLES,
  readingStepMode,
  type StepMode,
} from "../../../../shared/chat/export-roles";

const roles = defineModel<MessageRole[]>("roles", {
  default: () => [...EXPORT_MESSAGE_ROLES],
});
const roleOptions = [
  { role: "user", label: "用户", icon: UserRound },
  { role: "assistant", label: "助手", icon: Bot },
  { role: "system", label: "系统", icon: Settings2 },
  { role: "tool", label: "工具", icon: Wrench },
] as const;

const toggleRole = (role: MessageRole) => {
  roles.value = roles.value.includes(role)
    ? roles.value.filter((selected) => selected !== role)
    : [...roles.value, role];
};

interface Props {
  isSession?: boolean;
  presetCount?: number;
  maxRange?: number;
}

withDefaults(defineProps<Props>(), {
  isSession: false,
  presetCount: 0,
  maxRange: 1,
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
  () => useContextPipeline.value && !dialogueOnly.value
);
const visibleRoles = computed(() =>
  dialogueOnly.value
    ? roleOptions.filter(({ role }) => role === "user" || role === "assistant")
    : roleOptions
);

// 仅 Branch 模式使用的选项
const includePreset = defineModel<boolean>("includePreset", { default: false });
const mergePresetIntoMessages = defineModel<boolean>(
  "mergePresetIntoMessages",
  { default: true }
);
const range = defineModel<[number, number]>("range", { default: () => [1, 1] });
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
  transition: opacity 0.3s;
}

.options-section.is-disabled {
  opacity: 0.6;
  pointer-events: none;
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

.reading-section,
.roles-section {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
}
.reading-section .section-title {
  width: 100%;
}
.reading-section :deep(.el-checkbox),
.options-grid :deep(.el-checkbox) {
  margin: 0;
  height: 26px;
}
.roles-section:not(:last-child) {
  padding-bottom: 12px;
  border-bottom: var(--border-width) solid var(--border-color);
}
.reading-section .section-title,
.roles-section .section-title {
  margin-bottom: 0;
}
.role-toggles {
  display: flex;
  gap: 6px;
}
.role-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: var(--border-width) solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text-color-light);
  opacity: 0.5;
  cursor: pointer;
  transition:
    color 0.15s,
    background-color 0.15s,
    opacity 0.15s;
}
.role-toggle:hover {
  opacity: 0.85;
  background: color-mix(in srgb, var(--text-color) 6%, transparent);
}

.role-toggle.is-active {
  opacity: 1;
  color: var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
}
.role-toggle.is-active {
  border-color: color-mix(in srgb, var(--primary-color) 35%, transparent);
}
.role-toggle:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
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

.range-selector {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 8px;
}

.range-inputs {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  flex-wrap: wrap;
}

.range-separator {
  font-size: 13px;
  color: var(--text-color-light);
}

.range-total {
  font-size: 12px;
  color: var(--text-color-light);
  margin-left: 4px;
}

.range-slider {
  box-sizing: border-box;
  padding: 0 12px;
  margin-bottom: 8px;
}

:deep(.el-input-number--small) {
  width: 100px;
}
</style>
