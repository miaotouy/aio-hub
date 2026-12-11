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
import {
  computed,
  onMounted,
  onBeforeUnmount,
  watch,
  type Directive,
} from "vue";
import { ElMessageBox } from "element-plus";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import { createApprovalSettingsEditor } from "@/services/decision-arbiter/channelConfig";
import type {
  DecisionEngine,
  DecisionChannelSettings,
} from "@/services/decision-arbiter/types";
import { LLM_APPROVAL_MODEL_CAPABILITIES } from "@/services/decision-arbiter/llmApproval";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const emit = defineEmits<{
  "engine-change": [engine: DecisionEngine];
  "channel-change": [channel: DecisionChannelSettings];
}>();
const errorHandler = createModuleErrorHandler(
  "tool-calling/approval-model-settings"
);

const editor = createApprovalSettingsEditor();
const {
  config: decisionChannelSettings,
  loading: isLoading,
  saving: isDecisionChannelSaving,
  ready,
  dirty,
  hasPendingSave,
  error: saveError,
} = editor;
const isEditingDisabled = computed(
  () => !ready.value || isLoading.value || isDecisionChannelSaving.value
);
// ElInputNumber only initializes its inner aria-disabled on mount.
const syncNumberDisabled = (
  element: HTMLElement,
  { value }: { value: boolean }
) => {
  element.querySelector("input")?.setAttribute("aria-disabled", String(value));
};
const vSyncNumberDisabled: Directive<HTMLElement, boolean> = {
  mounted: syncNumberDisabled,
  updated: syncNumberDisabled,
};
const decisionEngine = computed<DecisionEngine>({
  get: () => decisionChannelSettings.value.engine ?? "jev",
  set: (engine) => {
    if (engine === decisionEngine.value) return;
    decisionChannelSettings.value = {
      ...decisionChannelSettings.value,
      engine,
      profileId: null,
      model: engine === "jev" ? "jev-latest" : "",
      timeoutMs: engine === "jev" ? 8_000 : 30_000,
    };
  },
});
const decisionTimeoutSeconds = computed({
  get: () => decisionChannelSettings.value.timeoutMs / 1_000,
  set: (seconds: number) => {
    decisionChannelSettings.value.timeoutMs = seconds * 1_000;
  },
});
const decisionChannelCombo = computed<string>({
  get: () => {
    const { profileId, model } = decisionChannelSettings.value;
    return profileId ? `${profileId}:${model}` : "";
  },
  set: (combo) => {
    if (!combo) {
      decisionChannelSettings.value = {
        ...decisionChannelSettings.value,
        profileId: null,
      };
      return;
    }
    const sepIndex = combo.indexOf(":");
    decisionChannelSettings.value = {
      ...decisionChannelSettings.value,
      profileId: combo.slice(0, sepIndex),
      model: combo.slice(sepIndex + 1),
    };
  },
});

watch(decisionEngine, (engine) => emit("engine-change", engine), {
  immediate: true,
});
watch(
  decisionChannelSettings,
  (channel) => emit("channel-change", { ...channel }),
  {
    immediate: true,
    deep: true,
  }
);

const handleSaveDecisionChannel = async () => {
  if (await editor.flush()) customMessage.success("审批模型配置已保存");
};
defineExpose({
  async canClose() {
    if (isDecisionChannelSaving.value || hasPendingSave.value) return false;
    if (!dirty.value) return true;
    try {
      await ElMessageBox.confirm(
        "关闭会放弃尚未保存的审批模型修改。",
        "放弃修改",
        {
          confirmButtonText: "放弃修改",
          cancelButtonText: "继续编辑",
          lockScroll: false,
        }
      );
      return true;
    } catch {
      return false;
    }
  },
  async flushSettings() {
    if (!dirty.value && !hasPendingSave.value && !isDecisionChannelSaving.value)
      return true;
    const saved = await editor.flush();
    if (!saved)
      customMessage.error(saveError.value || "审批模型配置保存失败，请重试");
    return saved;
  },
});
const handleReload = async () => {
  try {
    if (dirty.value || hasPendingSave.value)
      await ElMessageBox.confirm(
        "重新加载会放弃当前编辑，并读取已保存的审批模型设置。",
        "重新加载设置",
        {
          confirmButtonText: "重新加载",
          cancelButtonText: "保留编辑",
          lockScroll: false,
        }
      );
    await editor.refresh(true);
  } catch (error) {
    if (error === "cancel" || error === "close") return;
    errorHandler.handle(error, { showToUser: false });
  }
};
onMounted(() => {
  void editor.refresh();
});
onBeforeUnmount(() => editor.stop());
</script>

<template>
  <section
    class="approval-model-settings"
    data-testid="approval-model-settings"
  >
    <p class="form-hint">
      所有启用 AI 自动审批的智能体共用此配置，保存后立即生效。
    </p>
    <el-form label-position="top" size="small" :disabled="isEditingDisabled">
      <el-form-item label="审批模型类型">
        <el-radio-group
          v-model="decisionEngine"
          data-testid="approval-engine-selector"
        >
          <el-radio-button value="jev">JEV 决策模型</el-radio-button>
          <el-radio-button value="llm" data-testid="approval-engine-llm"
            >普通 LLM</el-radio-button
          >
        </el-radio-group>
      </el-form-item>
      <el-form-item label="审批模型">
        <LlmModelSelector
          v-model="decisionChannelCombo"
          :capabilities="
            decisionEngine === 'jev'
              ? { decision: true }
              : LLM_APPROVAL_MODEL_CAPABILITIES
          "
          :clearable="true"
          :disabled="isEditingDisabled"
          placeholder="请选择用于工具审批的模型"
          test-id="decision-channel-selector"
          popper-class="approval-model-selector-popper"
        />
        <div class="form-hint">模型审核失败时转人工处理。</div>
      </el-form-item>

      <el-form-item label="审核超时（秒）">
        <el-input-number
          v-model="decisionTimeoutSeconds"
          v-sync-number-disabled="isEditingDisabled"
          :min="1"
          :max="120"
          :step="1"
        />
      </el-form-item>
      <el-form-item label="审核并发上限">
        <el-input-number
          v-model="decisionChannelSettings.maxConcurrency"
          v-sync-number-disabled="isEditingDisabled"
          :min="1"
          :max="Number.MAX_SAFE_INTEGER"
          :precision="0"
          :step="1"
          aria-label="审核并发上限"
        />
        <div class="form-hint">
          超出上限的请求排队等待。调高后立即增加审核，调低后等待在途审核结束。
        </div>
      </el-form-item>
      <el-form-item v-if="decisionEngine === 'llm'" label="补充审批规则">
        <el-input
          v-model="decisionChannelSettings.llmInstructions"
          type="textarea"
          :rows="3"
          :maxlength="4000"
          placeholder="例如：允许读取工作目录中的文件；写入已有文件前转人工确认。"
        />
        <div class="form-hint">补充具体的操作范围与审批要求，保存后生效。</div>
      </el-form-item>

      <el-form-item>
        <el-button
          type="primary"
          plain
          data-testid="decision-channel-save"
          :disabled="isEditingDisabled || hasPendingSave"
          :loading="isDecisionChannelSaving"
          @click="handleSaveDecisionChannel"
        >
          保存审批模型配置
        </el-button>
      </el-form-item>
    </el-form>
    <div class="approval-save-status" role="status" aria-live="polite">
      <span v-if="saveError" class="save-error">{{ saveError }}</span>
      <span v-else-if="isLoading">正在加载设置…</span>
      <span v-else-if="isDecisionChannelSaving">正在保存…</span>
      <span v-else-if="dirty">有待保存的修改</span>
      <el-button
        v-if="hasPendingSave"
        size="small"
        :disabled="isLoading || isDecisionChannelSaving"
        @click="editor.retry()"
        >重试保存</el-button
      >
      <el-button
        v-if="saveError || dirty"
        size="small"
        :disabled="isLoading || isDecisionChannelSaving"
        @click="handleReload"
        >重新加载</el-button
      >
    </div>
  </section>
</template>

<style scoped>
.approval-model-settings {
  margin: 12px 0;
  padding-bottom: 4px;
  border-bottom: var(--border-width) solid var(--border-color);
}

.approval-save-status {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  font-size: 13px;
  margin-bottom: 8px;
}
.save-error {
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
}

.form-hint {
  flex-basis: 100%;
  margin: 4px 0 12px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--el-text-color-secondary);
}
</style>
