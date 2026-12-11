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
import { getBrowserClipboard } from "@/platform/browser";

import { ref, computed, onMounted, onUnmounted, watch } from "vue";
import { useStorage } from "@vueuse/core";
import { Play, Zap, RotateCcw, Copy } from "lucide-vue-next";
import RichCodeEditor from "@/components/common/RichCodeEditor.vue";
import { customMessage } from "@/utils/customMessage";
import { executeToolRequests } from "../core/executor";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
const observerController = new AbortController();
onUnmounted(() => observerController.abort());
import { VcpToolCallingProtocol } from "../core/protocols/vcp-protocol";

// 导入拆分后的子组件
import ParameterForm from "./executor/ParameterForm.vue";
import ExecutionResultCard from "./executor/ExecutionResultCard.vue";

const props = defineProps<{
  groups: any[];
}>();

const selectedMethod = ref<any>(null);
const selectedToolKey = useStorage<string>(
  "tool-calling-tester-selected-key",
  ""
);
const testToolName = useStorage<string>("tool-calling-tester-tool-name", "");
const formArgs = ref<Record<string, any>>({});
const testArgs = useStorage<string>("tool-calling-tester-args", "{\n  \n}");
const useJsonMode = useStorage<boolean>("tool-calling-tester-json-mode", false);
const executionResults = ref<any[]>([]);
const isExecuting = ref(false);

// 扁平化所有方法为分组选项
const methodOptions = computed(() =>
  props.groups.map((group) => ({
    label: group.toolName,
    toolId: group.toolId,
    options: group.methods.map((method: any) => ({
      value: `${group.toolId}_${method.name}`,
      label: method.displayName || method.name,
      subLabel: method.displayName ? method.name : undefined,
      method,
      group,
    })),
  }))
);

const applyMethod = (group: any, method: any) => {
  testToolName.value = `${group.toolId}_${method.name}`;
  selectedMethod.value = method;

  const argsObj: Record<string, any> = {};
  method.parameters.forEach((p: any) => {
    // 优先从 settingsSchema 中寻找默认值
    const schemaItem = group.settingsSchema?.find(
      (s: any) => s.modelPath === p.name
    );

    if (p.defaultValue !== undefined) {
      argsObj[p.name] = p.defaultValue;
    } else if (schemaItem?.defaultValue !== undefined) {
      argsObj[p.name] = schemaItem.defaultValue;
    } else {
      switch (p.type?.toLowerCase()) {
        case "number":
          if (p.required) argsObj[p.name] = 0;
          break;
        case "boolean":
          argsObj[p.name] = false;
          break;
        case "array":
          argsObj[p.name] = [];
          break;
        case "object":
          argsObj[p.name] = {};
          break;
        default:
          argsObj[p.name] = "";
      }
    }
  });

  formArgs.value = argsObj;
  testArgs.value = JSON.stringify(argsObj, null, 2);
  useJsonMode.value = false;
};
// 下拉选择时触发
const onMethodSelect = (key: string) => {
  if (!key) {
    selectedMethod.value = null;
    testToolName.value = "";
    return;
  }
  for (const group of props.groups) {
    for (const method of group.methods) {
      if (`${group.toolId}_${method.name}` === key) {
        applyMethod(group, method);
        return;
      }
    }
  }
};

// 页面加载或 groups 变化时，根据持久化的 key 恢复 selectedMethod
const restoreSelectedMethod = () => {
  if (selectedToolKey.value) {
    for (const group of props.groups) {
      for (const method of group.methods) {
        if (`${group.toolId}_${method.name}` === selectedToolKey.value) {
          selectedMethod.value = method;
          // 如果是 JSON 模式，需要同步回表单
          if (useJsonMode.value) {
            syncJsonToForm();
          } else {
            // 如果是表单模式，需要同步回 JSON
            try {
              formArgs.value = JSON.parse(testArgs.value);
            } catch (e) {
              // 忽略
            }
          }
          return;
        }
      }
    }
  }
};

onMounted(() => {
  restoreSelectedMethod();
});

// 监听 groups 变化，防止异步加载导致恢复失败
watch(
  () => props.groups,
  () => {
    if (!selectedMethod.value && selectedToolKey.value) {
      restoreSelectedMethod();
    }
  },
  { deep: true }
);

// 暴露加载方法（供父组件从 DiscoveryPane 跳转调用）
const loadMethod = (group: any, method: any) => {
  selectedToolKey.value = `${group.toolId}_${method.name}`;
  applyMethod(group, method);
};

defineExpose({ loadMethod });

const resetConfig = () => {
  selectedToolKey.value = "";
  testToolName.value = "";
  selectedMethod.value = null;
  testArgs.value = "{\n  \n}";
  formArgs.value = {};
  useJsonMode.value = false;
  customMessage.success("配置已重置");
};

const syncFormToJson = () => {
  testArgs.value = JSON.stringify(formArgs.value, null, 2);
};

const syncJsonToForm = () => {
  try {
    formArgs.value = JSON.parse(testArgs.value);
  } catch (e) {
    // 忽略解析错误
  }
};

const runExecutionTest = async () => {
  if (!testToolName.value) {
    customMessage.warning("请先选择目标方法");
    return;
  }

  isExecuting.value = true;
  try {
    let args = {};
    try {
      args = JSON.parse(testArgs.value);
    } catch (e) {
      customMessage.error("参数 JSON 格式错误");
      isExecuting.value = false;
      return;
    }

    // 寻找所属的 group 和 method
    let targetToolId = "";
    let targetMethodName = "";
    for (const group of props.groups) {
      for (const method of group.methods) {
        if (`${group.toolId}_${method.name}` === testToolName.value) {
          targetToolId = group.toolId;
          targetMethodName = method.name;
          break;
        }
      }
    }

    const results = await executeToolRequests(
      [
        {
          requestId: crypto.randomUUID(),
          toolId: targetToolId,
          methodName: targetMethodName,
          toolName: testToolName.value,
          args,
          rawBlock: "",
        },
      ],
      {
        caller: "user",
        config: {
          ...DEFAULT_TOOL_CALL_CONFIG,
          enabled: true,
          mode: "auto",
          defaultToolEnabled: true,
          defaultAutoApprove: true,
          timeout: 60000,
        },
        signal: observerController.signal,
        onStatusChange: (_id, status) => {
          if (status === "awaiting_approval")
            customMessage.info("任务等待审批，请在任务页查看并处理");
        },
      }
    );
    executionResults.value = [...results, ...executionResults.value].slice(
      0,
      10
    );
    if (!observerController.signal.aborted) customMessage.success("执行完成");
  } catch (e: any) {
    if (!observerController.signal.aborted)
      customMessage.error("执行异常: " + e.message);
  } finally {
    isExecuting.value = false;
  }
};
const clearHistory = () => {
  executionResults.value = [];
};

const vcpProtocol = new VcpToolCallingProtocol();

const generateVcpCommand = () => {
  if (!selectedMethod.value || !selectedToolKey.value) {
    customMessage.warning("请先选择目标方法");
    return;
  }

  try {
    const args = JSON.parse(testArgs.value);

    // 寻找所属的 group
    let currentGroup = null;
    for (const group of props.groups) {
      if (group.methods.some((m: any) => m === selectedMethod.value)) {
        currentGroup = group;
        break;
      }
    }

    if (!currentGroup) {
      customMessage.error("未找到对应工具组");
      return;
    }

    const vcpText = vcpProtocol.formatToolRequest(
      currentGroup.toolId,
      selectedMethod.value.name,
      args
    );
    getBrowserClipboard().writeText(vcpText);
    customMessage.success("VCP 指令已复制到剪贴板");
  } catch (e: any) {
    customMessage.error("生成失败: " + e.message);
  }
};
</script>

<template>
  <div class="pane executor-pane">
    <div class="executor-layout">
      <!-- 左侧配置 -->
      <div class="config-panel scrollbar-styled">
        <div class="config-section">
          <div class="section-label-row">
            <label>目标工具方法</label>
            <div class="label-actions">
              <el-tag
                v-if="selectedMethod"
                size="small"
                type="info"
                class="method-tag"
              >
                {{ selectedMethod.toolName || selectedMethod.name }}
              </el-tag>
              <el-tooltip content="重置配置" placement="top" :show-after="500">
                <el-button
                  link
                  :icon="RotateCcw"
                  class="reset-icon-btn"
                  @click="resetConfig"
                />
              </el-tooltip>
            </div>
          </div>
          <el-select
            v-model="selectedToolKey"
            filterable
            placeholder="搜索或选择方法..."
            class="w-full"
            @change="onMethodSelect"
          >
            <el-option-group
              v-for="group in methodOptions"
              :key="group.toolId"
              :label="group.label"
            >
              <el-option
                v-for="opt in group.options"
                :key="opt.value"
                :value="opt.value"
                :label="opt.label"
              >
                <div class="opt-item">
                  <span class="opt-label">{{ opt.label }}</span>
                  <span v-if="opt.subLabel" class="opt-sub">{{
                    opt.subLabel
                  }}</span>
                </div>
              </el-option>
            </el-option-group>
          </el-select>
        </div>

        <div class="config-section flex-1 overflow-hidden">
          <div class="section-label-row">
            <label>调用参数</label>
            <el-radio-group v-model="useJsonMode" size="small">
              <el-radio-button :value="false">表单</el-radio-button>
              <el-radio-button :value="true">JSON</el-radio-button>
            </el-radio-group>
          </div>

          <div class="editor-wrapper">
            <!-- 表单模式 -->
            <ParameterForm
              v-if="!useJsonMode"
              v-model="formArgs"
              :method="selectedMethod"
              @change="syncFormToJson"
            />

            <!-- JSON 模式 -->
            <RichCodeEditor
              v-else
              v-model:value="testArgs"
              language="json"
              height="100%"
              @change="syncJsonToForm"
            />
          </div>
        </div>
      </div>

      <!-- 右侧结果 -->
      <div class="result-panel">
        <div class="section-header">
          <div class="header-actions">
            <el-button
              type="primary"
              :loading="isExecuting"
              :icon="Play"
              @click="runExecutionTest"
            >
              触发调用
            </el-button>
            <el-tooltip
              content="生成 VCP 格式指令并复制，用于解析器测试"
              placement="top"
              :show-after="500"
            >
              <el-button :icon="Copy" @click="generateVcpCommand">
                生成 VCP
              </el-button>
            </el-tooltip>
          </div>
          <div class="header-right">
            <span class="result-label"
              >执行反馈 ({{ executionResults.length }}/10)</span
            >
            <el-button
              v-if="executionResults.length"
              link
              type="primary"
              size="small"
              @click="clearHistory"
              >清空</el-button
            >
          </div>
        </div>

        <div class="results-list scrollbar-styled">
          <div
            v-if="!executionResults.length && !isExecuting"
            class="empty-results"
          >
            <Zap :size="48" />
            <p>等待指令执行...</p>
          </div>

          <ExecutionResultCard
            v-for="res in executionResults"
            :key="res.requestId"
            :res="res"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pane {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.executor-layout {
  flex: 1;
  display: grid;
  grid-template-columns: 380px 1fr;
  overflow: hidden;
}

.config-panel {
  backdrop-filter: blur(var(--ui-blur));
  border-right: var(--border-width) solid var(--border-color);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
  background-color: rgba(var(--sidebar-bg-rgb), 0.3);
}

.config-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.config-panel :deep(.el-select),
.config-panel :deep(.el-input),
.config-panel :deep(.el-textarea),
.config-panel :deep(.el-button),
.config-panel :deep(.el-radio__inner),
.config-panel :deep(.el-radio-group),
.config-panel :deep(.el-checkbox__inner),
.config-panel :deep(.el-checkbox-group),
.config-panel :deep(.cm-panels),
.config-panel :deep(.cm-button) {
  backdrop-filter: none;
}

.section-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.section-label-row label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-color-secondary);
}

.label-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.method-tag {
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reset-icon-btn {
  padding: 4px;
  height: auto;
  color: var(--text-color-secondary);
  opacity: 0.6;
  transition: all 0.2s;
}

.reset-icon-btn:hover {
  color: var(--el-color-danger);
  opacity: 1;
  transform: rotate(-90deg);
}

.editor-wrapper {
  flex: 1;
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
  background-color: var(--vscode-editor-background);
  display: flex;
  flex-direction: column;
}

.result-panel {
  display: flex;
  flex-direction: column;
  background-color: var(--bg-color);
  min-width: 0;
}

.section-header {
  backdrop-filter: blur(var(--ui-blur));
  padding: 8px 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.result-label {
  font-size: 12px;
  color: var(--text-color-secondary);
  white-space: nowrap;
}

.results-list {
  flex: 1;
  padding: 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.opt-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.opt-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.opt-sub {
  font-size: 11px;
  color: var(--text-color-secondary);
  font-family: var(--el-font-family-mono);
  opacity: 0.7;
}

.w-full {
  width: 100%;
}
.flex-1 {
  flex: 1;
}
.overflow-hidden {
  overflow: hidden;
}

.scrollbar-styled::-webkit-scrollbar {
  width: 5px;
}

.scrollbar-styled::-webkit-scrollbar-thumb {
  background: rgba(var(--el-color-info-rgb), 0.2);
  border-radius: 10px;
}

.empty-results {
  border-radius: 8px;
  padding: 24px;
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  flex: 0 0 auto;
  margin: auto;
  max-width: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: var(--text-color-secondary);
  gap: 8px;
}
</style>
