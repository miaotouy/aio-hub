<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import type { ChatToolFormatMode } from "@/shared/chat/tool-delivery";
import { useAgentToolConfig } from "../useAgentToolConfig";
import { useAgentEditorNavigation } from "../navigation";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useVcpStore } from "@/tools/vcp-connector/stores/vcpConnectorStore";
import { supportsVisualToolPreview } from "@/shared/chat/channel-tool-handling";
import {
  nativeBatchTools,
  ORCHESTRATE,
} from "@/shared/tool-calling/native-directory";
import {
  createNativeDirectoryPreview,
  nativePreviewSupport,
  usePreviewSkills,
} from "../toolPreview";
import { toolCatalog } from "@/services/tool-catalog";
import { useToolCalling } from "@/tools/tool-calling/composables/useToolCalling";
// 宏示例常量（避免格式化工具添加空格）
const toolPromptMacro = "{{tool_prompt}}";
const toolsParamMacro = "{{tools::id}}";

const { editForm } = useAgentToolConfig();
const { navigateTo } = useAgentEditorNavigation();

const selectedToolDeliveryMode = computed<ChatToolFormatMode>(
  () => editForm.toolCallConfig?.formatMode ?? "text"
);

const switchToPersonality = () =>
  navigateTo({ sectionId: "character.prompts", settingId: "presetMessages" });

const toolDeliveryOptions = [
  {
    value: "auto",
    label: "自动",
    description: "按渠道和模型能力优先使用原生函数，其余使用 VCP 文本。",
  },
  {
    value: "text",
    label: "VCP 文本",
    description:
      "通过文本调用工具。直连模型时由 AIO 执行，经 VCP 调用 AIO 方法时需先在 VCP 注册。",
  },
  {
    value: "native",
    label: "模型原生",
    description:
      "由 AIO 执行勾选的原生函数。经 VCP 时，还可使用角色预设中的 VCP 文本工具。",
  },
] as const satisfies readonly {
  value: ChatToolFormatMode;
  label: string;
  description: string;
}[];

const selectedToolDeliveryDescription = computed(
  () =>
    (
      toolDeliveryOptions.find(
        (option) => option.value === selectedToolDeliveryMode.value
      ) ?? toolDeliveryOptions[0]
    ).description
);

const { profiles } = useLlmProfiles();
const vcp = useVcpStore();
const { getDiscoveredMethods } = useToolCalling();
const config = computed(() => editForm.toolCallConfig);
const boundSkills = usePreviewSkills(
  () => config.value,
  () =>
    config.value.nativeOrchestration &&
    selectedToolDeliveryMode.value !== "text"
);

const orchestrationPreview = computed(() => {
  const c = config.value;
  if (!c.nativeOrchestration) return;
  if (selectedToolDeliveryMode.value === "text") return "仅原生投递";
  if (!c.enabled) return "AIO 工具调用已关闭";
  const profile = profiles.value.find((p) => p.id === editForm.profileId);
  const support = nativePreviewSupport(
    profile,
    editForm.modelId,
    vcp.config.wsUrl
  );
  if ("warning" in support) return support.warning;
  if (toolCatalog.error.value || !toolCatalog.isReady() || !boundSkills.value)
    return;
  const { primary, deferred } = createNativeDirectoryPreview(
    getDiscoveredMethods(),
    editForm,
    supportsVisualToolPreview(profile, editForm.modelId, vcp.config.wsUrl),
    boundSkills.value
  );
  const includesOrchestration = (available: typeof primary) =>
    nativeBatchTools(available, c).some((tool) =>
      tool.methods.some((m) => m.name === ORCHESTRATE)
    );
  if (includesOrchestration(primary)) return "声明预览 · 首轮包含 orchestrate";
  for (const group of deferred.values()) {
    if (includesOrchestration([...primary, ...group]))
      return "声明预览 · 按需加载后加入 orchestrate";
  }
  return "声明预览 · 暂无支持编排的 AIO 方法";
});
</script>
<template>
  <section class="delivery">
    <header data-setting-id="toolDeliveryMode">
      <h2>投递与编排</h2>
      <span>工具投递</span>
      <el-radio-group
        :model-value="selectedToolDeliveryMode"
        aria-label="工具投递"
        @update:model-value="config.formatMode = $event"
      >
        <el-radio-button
          v-for="item in toolDeliveryOptions"
          :key="item.value"
          :value="item.value"
          >{{ item.label }}</el-radio-button
        >
      </el-radio-group>
    </header>
    <p>{{ selectedToolDeliveryDescription }}</p>
    <section>
      <h3>原生函数</h3>
      <div class="option" data-setting-id="execution.nativeOrchestration">
        <strong>JS 工具编排</strong>
        <el-switch v-model="config.nativeOrchestration" aria-label="工具编排" />
        <span v-if="orchestrationPreview" role="status">{{
          orchestrationPreview
        }}</span>
      </div>
      <p>
        模型可用 JavaScript 串联已加载的 AIO 内置工具，每次调用沿用各自的审批规则。
        加载可编排的方法后，模型就能使用 <code>orchestrate</code>。
        VCP 桥接和外部插件由模型在脚本外直接调用。
      </p>
      <div class="option" data-setting-id="execution.semanticSearch">
        <strong>合并搜索</strong>
        <el-switch v-model="config.semanticSearch" aria-label="合并搜索" />
      </div>
      <p>
        网页与资料库共用搜索入口，可按库名查找。自定义过说明的方法保留独立入口。
      </p>
    </section>
    <section>
      <h3>对话历史</h3>
      <div class="option" data-setting-id="delivery.branchHistory">
        <strong>会话历史回读</strong>
        <el-switch
          :model-value="config.branchHistory === true"
          aria-label="会话历史回读"
          @update:model-value="config.branchHistory = $event === true"
        />
      </div>
      <p>
        允许模型查阅当前会话各分支的历史发言。提及其他会话时，模型可在本轮查阅所选分支。
      </p>
    </section>
    <section>
      <header>
        <h3>VCP 文本</h3>
        <el-button link type="primary" @click="switchToPersonality"
          >编辑提示词</el-button
        >
      </header>
      <div class="option" data-setting-id="delivery.convertRole">
        <strong>角色转换</strong>
        <el-switch
          v-model="config.convertToolRoleToUser"
          aria-label="角色转换"
        />
        <span>以用户身份发送工具结果</span>
      </div>
      <p>
        开启 AIO 工具调用后，文本投递会自动补齐工具说明。可在预设中用
        <code>{{ toolPromptMacro }}</code> 指定位置，或用
        <code>{{ toolsParamMacro }}</code> 指定工具。
      </p>
    </section>
  </section>
</template>
<style scoped>
.delivery {
  font-size: 14px;
}
header,
.option {
  display: flex;
  align-items: center;
  gap: 6px 14px;
  flex-wrap: wrap;
}
h2,
h3 {
  margin: 0 auto 0 0;
  font-size: 17px;
  font-weight: 600;
}
h3 {
  font-size: 15px;
}
section section {
  margin-top: 16px;
  padding: 14px 16px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--container-bg);
}
.option {
  margin-top: 8px;
}
.option strong {
  min-width: 6em;
  font-weight: 500;
}
p,
.option span {
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-color-secondary);
}
p {
  margin: 5px 0 8px;
}
p:last-child {
  margin-bottom: 0;
}
.option [role="status"] {
  color: var(--el-color-primary);
}
</style>
