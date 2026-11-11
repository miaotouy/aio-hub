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
import { inject, ref, computed, watch, onUnmounted } from "vue";
import { usePageActivity } from "@/composables/usePageActivity";
import { MagicStick, Folder, Collection } from "@element-plus/icons-vue";
import MacroSelector from "../../selectors/MacroSelector.vue";
import type { MacroDefinition } from "@/tools/llm-chat/macro-engine";
import { MacroProcessor } from "@/tools/llm-chat/macro-engine/MacroProcessor";
import type { ChatAgent } from "../../../../../shared/agents/types";

// 宏示例常量（避免格式化工具添加空格）
const timeMacro = "{{time}}";
const dateMacro = "{{date}}";
const datetimeMacro = "{{datetime}}";
const shichenMacro = "{{shichen}}";

const editForm = inject<any>("agent-edit-form");
const mode = inject<any>("mode");
const assetsDialogVisible = inject<any>("assets-dialog-visible");
const macroSelectorVisible = ref(false);

// 子智能体调用扩展配置：以可写 computed 双向绑定到 editForm.subAgentConfig，
// 缺省字段自动按默认值补齐（旧存量配置不含 modelBindingMode 等字段）
const subAgentModelBindingMode = computed({
  get: () => editForm.subAgentConfig?.modelBindingMode ?? "inherit_caller",
  set: (value: "inherit_caller" | "prefer_self") => {
    editForm.subAgentConfig.modelBindingMode = value;
  },
});

const subAgentMaxDelegationDepth = computed({
  get: () => editForm.subAgentConfig?.maxDelegationDepth ?? 1,
  set: (value: number | undefined) => {
    editForm.subAgentConfig.maxDelegationDepth = value ?? 1;
  },
});

const subAgentOnlySubVisible = computed({
  get: () => editForm.subAgentConfig?.onlySubVisible === true,
  set: (value: boolean) => {
    editForm.subAgentConfig.onlySubVisible = value;
  },
});

// 资产分组统计
const assetGroupStats = computed(() => {
  const counts: Record<string, number> = {};
  // 初始化自定义分组
  editForm.assetGroups.forEach((g: any) => (counts[g.id] = 0));
  counts["default"] = 0;

  // 统计资产
  editForm.assets.forEach((asset: any) => {
    const gid =
      asset.group && counts[asset.group] !== undefined
        ? asset.group
        : "default";
    counts[gid]++;
  });
  return counts;
});

const sortedAssetGroups = computed(() => {
  return [...editForm.assetGroups].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
  );
});

// 虚拟时间预览相关
const virtualTimeEnabled = inject<any>("virtual-time-enabled");
const activeTab = inject<any>("active-tab");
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
    activeTab.value === "capabilities"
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
    <!-- 资产管理 -->
    <div class="section-group" data-setting-id="assets">
      <div class="section-group-title">资产管理</div>
      <div class="form-hint" style="margin-bottom: 12px">
        管理该智能体的专属资产（图片、音频等）。上传后可通过宏或 ID
        在对话中引用。
      </div>
      <div style="display: flex; align-items: center; gap: 16px">
        <el-button
          type="primary"
          plain
          @click="assetsDialogVisible = true"
          :disabled="mode === 'create'"
        >
          打开资产管理器
        </el-button>
        <span
          v-if="mode === 'create'"
          style="font-size: 12px; color: var(--el-color-warning)"
        >
          请先保存智能体后再管理资产
        </span>
        <span
          v-else
          style="font-size: 12px; color: var(--el-text-color-secondary)"
        >
          当前包含 {{ editForm.assets.length }} 个资产
        </span>
      </div>

      <!-- 资产分组预览 -->
      <div
        class="asset-groups-preview"
        v-if="editForm.assets.length > 0 || editForm.assetGroups.length > 0"
      >
        <div
          v-for="group in sortedAssetGroups"
          :key="group.id"
          class="group-preview-item"
        >
          <div class="group-icon">
            <span v-if="group.icon">{{ group.icon }}</span>
            <el-icon v-else><Folder /></el-icon>
          </div>
          <div class="group-info">
            <div class="group-name" :title="group.displayName">
              {{ group.displayName }}
            </div>
            <div class="group-count">
              {{ assetGroupStats[group.id] }} 个资产
            </div>
          </div>
        </div>
        <div v-if="assetGroupStats['default'] > 0" class="group-preview-item">
          <div class="group-icon">
            <el-icon><Collection /></el-icon>
          </div>
          <div class="group-info">
            <div class="group-name">未分组</div>
            <div class="group-count">
              {{ assetGroupStats["default"] }} 个资产
            </div>
          </div>
        </div>
      </div>
    </div>

    <el-divider />

    <!-- 子智能体调用 -->
    <div class="section-group" data-setting-id="subAgent">
      <div class="section-group-title">子智能体调用</div>
      <div class="form-hint" style="margin-bottom: 12px">
        允许其他智能体通过“子智能体交互”工具调用当前智能体，适合把专门角色作为后台协作对象。
      </div>
      <el-form-item label="允许被调用">
        <el-switch
          v-model="editForm.subAgentConfig.enabled"
          active-text="可作为子智能体"
          inactive-text="仅用于普通对话"
        />
      </el-form-item>

      <template v-if="editForm.subAgentConfig.enabled">
        <el-form-item label="模型偏好">
          <el-radio-group v-model="subAgentModelBindingMode">
            <el-radio value="inherit_caller">跟随父会话模型</el-radio>
            <el-radio value="prefer_self">使用自身模型</el-radio>
          </el-radio-group>
          <div class="setting-hint">
            「跟随父会话」上下文成本最低且开箱即用；「优先自身模型」用于大模型特化节点，自身配置失效时自动回退父会话模型。
          </div>
        </el-form-item>
        <el-form-item label="最大派发深度">
          <el-input-number
            v-model="subAgentMaxDelegationDepth"
            :min="1"
            :max="3"
            :step="1"
            :precision="0"
          />
          <div class="setting-hint">
            允许的子智能体嵌套调用层数（1 ~ 3）。设为 1
            时子智能体不可继续派发子任务，防止递归失控。
          </div>
        </el-form-item>
        <el-form-item label="仅子智能体可见">
          <el-switch v-model="subAgentOnlySubVisible" />
          <div class="setting-hint">
            开启后在主聊天的智能体列表中隐藏当前智能体，仅在子智能体调度与智能体大厅中可见，避免专项工作节点污染日常对话列表。
          </div>
        </el-form-item>
      </template>
    </div>

    <el-divider />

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
.asset-groups-preview {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 12px;
  margin-top: 16px;
}
.group-preview-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  background: var(--el-fill-color-light);
  border-radius: 8px;
  border: 1px solid var(--el-border-color-lighter);
}
.group-icon {
  font-size: 20px;
  color: var(--el-text-color-secondary);
}
.group-info {
  flex: 1;
  overflow: hidden;
}
.group-name {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.group-count {
  font-size: 11px;
  color: var(--el-text-color-secondary);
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

.tool-config-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 0 24px;
  margin-bottom: 16px;
  padding: 12px;
  background: var(--el-fill-color-extra-light);
  border-radius: 8px;
}

.discovered-tools-box {
  margin-top: 16px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  overflow: hidden;
}

.box-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.box-title {
  font-size: 13px;
  font-weight: bold;
  color: var(--el-text-color-primary);
}

.box-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tools-list {
  max-height: 300px;
  overflow-y: auto;
}

.tool-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px;
  border-bottom: 1px solid var(--el-border-color-extra-lighter);
}

.tool-item:last-child {
  border-bottom: none;
}

.tool-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.tool-name {
  font-size: 14px;
  font-weight: 500;
}

.tool-id {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.tool-methods {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.method-tag {
  font-family: var(--el-font-family-mono);
}
</style>
