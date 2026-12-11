<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { inject, ref, computed, watch, onUnmounted } from "vue";
import { useAgentEditorNavigation } from "../navigation";
import { usePageActivity } from "@/composables/usePageActivity";
import { MagicStick } from "@element-plus/icons-vue";
import MacroSelector from "../../selectors/MacroSelector.vue";
import type { MacroDefinition } from "@/tools/llm-chat/macro-engine";
import { MacroProcessor } from "@/tools/llm-chat/macro-engine/MacroProcessor";
import type { ChatAgent } from "@/shared/agents/types";
const editForm = inject<any>("agent-edit-form");
const macroSelectorVisible = ref(false);
const timeMacro = "{{time}}",
  dateMacro = "{{date}}",
  datetimeMacro = "{{datetime}}",
  shichenMacro = "{{shichen}}";
const virtualTimeEnabled = inject<any>("virtual-time-enabled");
const { activeSection } = useAgentEditorNavigation();
const macroPreviewInput = ref("{{time}} | {{datetime_cn}} | {{shichen}}");
const macroPreviewResult = ref("");
let previewTimer: ReturnType<typeof setInterval> | null = null;
const isPageActive = usePageActivity();
let previewVersion = 0;

const parseMacroPreview = async (input: string): Promise<string> => {
  if (!input.trim()) return "";
  const extraContext = {
    agent:
      virtualTimeEnabled.value && editForm.virtualTimeConfig
        ? ({
            virtualTimeConfig: {
              virtualBaseTime: editForm.virtualTimeConfig.virtualBaseTime,
              realBaseTime: editForm.virtualTimeConfig.realBaseTime,
              timeScale: editForm.virtualTimeConfig.timeScale,
            },
          } as ChatAgent)
        : undefined,
  };
  const macroPattern = /\{\{([a-zA-Z_][a-zA-Z0-9_]*)(?:::([^}]*))?\}\}/g;
  let result = input;
  const matches = Array.from(input.matchAll(macroPattern));
  const replacements = new Map<string, string>();

  for (const match of matches) {
    const fullMatch = match[0];
    const macroName = match[1];
    const argsStr = match[2];
    const args = argsStr ? argsStr.split("::") : undefined;
    if (replacements.has(fullMatch)) continue;
    try {
      const value = await MacroProcessor.executeDirectly(
        macroName,
        args,
        extraContext
      );
      replacements.set(
        fullMatch,
        value !== null ? value : `[无效宏: ${macroName}]`
      );
    } catch (e) {
      replacements.set(fullMatch, `[错误: ${macroName}]`);
    }
  }
  for (const [key, value] of replacements) {
    result = result.split(key).join(value);
  }
  return result;
};

const updateMacroPreview = async () => {
  const version = previewVersion;
  const result = await parseMacroPreview(macroPreviewInput.value);
  if (version === previewVersion && isPageActive.value)
    macroPreviewResult.value = result;
};

const startPreviewTimer = () => {
  stopPreviewTimer();
  updateMacroPreview();
  previewTimer = setInterval(updateMacroPreview, 1000);
};

const stopPreviewTimer = () => {
  previewVersion++;
  if (previewTimer) {
    clearInterval(previewTimer);
    previewTimer = null;
  }
};

const shouldTimerBeRunning = computed(
  () =>
    isPageActive.value &&
    virtualTimeEnabled.value &&
    activeSection.value === "scene.timeline"
);

watch(
  () => [
    shouldTimerBeRunning.value,
    editForm.virtualTimeConfig?.virtualBaseTime,
    editForm.virtualTimeConfig?.realBaseTime,
    editForm.virtualTimeConfig?.timeScale,
    macroPreviewInput.value,
  ],
  ([isRunning]) => {
    if (isRunning) startPreviewTimer();
    else stopPreviewTimer();
  },
  { deep: true, immediate: true, flush: "sync" }
);

onUnmounted(stopPreviewTimer);

const setRealBaseToNow = () => {
  if (editForm.virtualTimeConfig) {
    editForm.virtualTimeConfig.realBaseTime = new Date().toISOString();
  }
};

const handleInsertMacro = (macro: MacroDefinition) => {
  const insertText = macro.example || `{{${macro.name}}}`;
  macroPreviewInput.value += insertText;
  macroSelectorVisible.value = false;
};
</script>
<template>
  <div class="agent-section">
    <!-- 虚拟时间线 -->
    <div class="section-group" data-setting-id="virtualTime">
      <div class="section-group-title">虚拟时间线</div>
      <div class="form-hint" style="margin-bottom: 12px">
        设定智能体的虚拟时间流逝规则。启用后，{{ timeMacro }}
        等宏将基于此配置计算时间。
      </div>
      <el-form-item label="启用虚拟时间">
        <el-switch v-model="virtualTimeEnabled" />
      </el-form-item>

      <template v-if="virtualTimeEnabled && editForm.virtualTimeConfig">
        <el-form-item label="虚拟基准点">
          <el-date-picker
            v-model="editForm.virtualTimeConfig.virtualBaseTime"
            type="datetime"
            placeholder="设定虚拟世界的起始时间"
            style="width: 100%"
          />
        </el-form-item>
        <el-form-item label="现实基准点">
          <div style="display: flex; gap: 8px; width: 100%">
            <el-date-picker
              v-model="editForm.virtualTimeConfig.realBaseTime"
              type="datetime"
              placeholder="对应现实世界的时刻"
              style="flex: 1"
            />
            <el-button @click="setRealBaseToNow">设为现在</el-button>
          </div>
        </el-form-item>
        <el-form-item label="时间流速">
          <el-input-number
            v-model="editForm.virtualTimeConfig.timeScale"
            :step="0.1"
            :precision="2"
          />
        </el-form-item>

        <!-- 预览 -->
        <div class="macro-preview-box">
          <div class="preview-title">实时预览</div>
          <div class="macro-input-wrapper">
            <el-input
              v-model="macroPreviewInput"
              placeholder="输入要测试的宏，如 {{time}}"
              clearable
            />
            <el-popover
              v-model:visible="macroSelectorVisible"
              placement="bottom-end"
              :width="400"
              trigger="click"
            >
              <template #reference>
                <el-button plain :icon="MagicStick">插入宏</el-button>
              </template>
              <MacroSelector filter="contextFree" @insert="handleInsertMacro" />
            </el-popover>
          </div>
          <div class="macro-preview-result">
            {{ macroPreviewResult || "（输入宏后显示结果）" }}
          </div>
          <div class="form-hint">
            支持：{{ timeMacro }}, {{ dateMacro }}, {{ datetimeMacro }},
            {{ shichenMacro }} 等
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
<style scoped>
.section-group {
  margin-bottom: 24px;
}
.section-group-title {
  font-size: 16px;
  font-weight: bold;
  margin-bottom: 12px;
}
.form-hint {
  font-size: 12px;
  color: var(--text-color-secondary);
  margin-top: 4px;
}
.macro-preview-box {
  margin-top: 16px;
  padding: 16px;
  background: var(--container-bg);
  border-radius: 8px;
  border: 1px solid var(--el-border-color-lighter);
}
.preview-title {
  font-size: 12px;
  font-weight: bold;
  color: var(--el-text-color-secondary);
  margin-bottom: 12px;
  text-transform: uppercase;
  letter-spacing: 1px;
}
.macro-input-wrapper {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}
.macro-preview-result {
  padding: 12px;
  background: var(--el-fill-color-light);
  border-radius: 6px;
  font-size: 14px;
  word-break: break-all;
  min-height: 40px;
}
</style>
