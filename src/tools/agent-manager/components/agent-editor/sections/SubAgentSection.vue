<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { inject, computed, ref } from "vue";
import {
  DEFAULT_SUB_AGENT_CONFIG,
  MAX_DELEGATION_DEPTH_LIMIT,
  type ChatAgent,
} from "@/shared/agents/types";
import { useAgentEditorNavigation } from "../navigation";

const editForm = inject<ChatAgent>("agent-edit-form")!;
const { navigateTo } = useAgentEditorNavigation();
const receptionSettings = ref<HTMLDetailsElement>();

function revealSetting(id: string) {
  if (id === "subAgent.receive" && receptionSettings.value)
    receptionSettings.value.open = true;
}

defineExpose({ revealSetting });

function config() {
  return (editForm.subAgentConfig ??= { ...DEFAULT_SUB_AGENT_CONFIG });
}

const allowsDelegation = computed({
  get: () => editForm.subAgentConfig?.enabled === true,
  set: (value: boolean) => {
    config().enabled = value;
  },
});

const subAgentModelBindingMode = computed({
  get: () => editForm.subAgentConfig?.modelBindingMode ?? "inherit_caller",
  set: (value: "inherit_caller" | "prefer_self") => {
    config().modelBindingMode = value;
  },
});

const subAgentMaxDelegationDepth = computed({
  get: () => editForm.subAgentConfig?.maxDelegationDepth ?? 1,
  set: (value: number | undefined) => {
    config().maxDelegationDepth = value ?? 1;
  },
});

const subAgentOnlySubVisible = computed({
  get: () => editForm.subAgentConfig?.onlySubVisible === true,
  set: (value: boolean) => {
    config().onlySubVisible = value;
  },
});
</script>
<template>
  <div class="agent-section">
    <div class="section-group" data-setting-id="subAgent">
      <div class="section-header">
        <h2 class="section-group-title">子智能体</h2>
        <el-button
          link
          type="primary"
          @click="
            navigateTo({
              sectionId: 'abilities.tools',
              settingId: 'tool.sub-agent',
            })
          "
          >调用其他角色</el-button
        >
      </div>
      <el-form-item label="允许被调用">
        <el-switch v-model="allowsDelegation" aria-label="允许被调用" />
        <div class="setting-hint">允许当前角色接收其他角色派发的任务。</div>
      </el-form-item>
      <el-form-item label="在主聊天列表隐藏" data-setting-id="subAgent.hidden">
        <el-switch
          v-model="subAgentOnlySubVisible"
          aria-label="在主聊天列表隐藏"
        />
      </el-form-item>
      <details
        ref="receptionSettings"
        class="reception-settings"
        data-setting-id="subAgent.receive"
      >
        <summary>接收任务设置</summary>
        <el-form-item label="模型偏好">
          <el-radio-group v-model="subAgentModelBindingMode">
            <el-radio value="inherit_caller">跟随父会话模型</el-radio>
            <el-radio value="prefer_self">优先使用自身模型</el-radio>
          </el-radio-group>
          <div class="setting-hint">自身模型不可用时，使用父会话的模型。</div>
        </el-form-item>
        <el-form-item label="最大接收深度">
          <el-input-number
            v-model="subAgentMaxDelegationDepth"
            :min="1"
            :max="MAX_DELEGATION_DEPTH_LIMIT"
            :step="1"
            :precision="0"
          />
          <div class="setting-hint">
            设为 1 时，当前角色只接收主会话直接派发的任务。设为 2 或 3
            时，也接收相应层数的子任务。
          </div>
        </el-form-item>
      </details>
    </div>
  </div>
</template>
<style scoped>
.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.section-group-title {
  font-size: 17px;
  font-weight: 600;
  margin: 0;
}
.reception-settings summary {
  cursor: pointer;
  color: var(--el-text-color-primary);
  font-weight: 600;
  margin-bottom: 12px;
}
</style>
