<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import type { ChatToolFormatMode } from "@/shared/chat/tool-delivery";
import { useAgentToolConfig } from "../useAgentToolConfig";
import { useAgentEditorNavigation } from "../navigation";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useVcpStore } from "@/tools/vcp-connector/stores/vcpConnectorStore";
import {
  resolveChannelToolHandling,
  supportsVisualToolPreview,
} from "@/shared/chat/channel-tool-handling";
import { nativeToolSupport } from "@/shared/chat/native-tool-adapter";
import {
  nativeDirectory,
  nativeBatchTools,
  ORCHESTRATE,
} from "@/shared/tool-calling/native-directory";
import { createToolPreview, usePreviewSkills } from "../toolPreview";
import { toolCatalog } from "@/services/tool-catalog";
import { useToolCalling } from "@/tools/tool-calling/composables/useToolCalling";
import {
  hasToolInstructions,
  hasToolSourceSlot,
  ownsPresetSource,
  PRESET_SOURCE_ANCHORS,
} from "@/shared/chat/anchors";
import { someEnabledPresetText } from "@/shared/chat/preset-content";
// 宏示例常量（避免格式化工具添加空格）
const toolPromptMacro = "{{tool_prompt}}";
const toolsParamMacro = "{{tools::id}}";

const { editForm } = useAgentToolConfig();
const { navigateTo } = useAgentEditorNavigation();

const selectedToolDeliveryMode = computed<ChatToolFormatMode>(
  () => editForm.toolCallConfig?.formatMode ?? "text"
);

const canUseTextToolPrompt = computed(
  () => selectedToolDeliveryMode.value !== "native"
);

// 宏检查
const isToolsMacroMissing = computed(() => {
  if (!editForm.toolCallConfig?.enabled || !canUseTextToolPrompt.value)
    return false;
  return !someEnabledPresetText(
    editForm.presetMessages ?? [],
    editForm.presetGroups ?? [],
    hasToolInstructions
  );
});
const canInjectToolPrompt = computed(
  () =>
    !ownsPresetSource(editForm, PRESET_SOURCE_ANCHORS.TOOL) &&
    !someEnabledPresetText(
      editForm.presetMessages ?? [],
      editForm.presetGroups ?? [],
      (text) => hasToolSourceSlot(text, true)
    )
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
  if (!profile || !profile.models.some((m) => m.id === editForm.modelId))
    return;
  const { handling, isVcpTextChannel } = resolveChannelToolHandling(
    profile,
    vcp.config.wsUrl
  );
  if (
    !isVcpTextChannel &&
    (handling.callConsumer !== "aio" ||
      !["transparent", "none"].includes(handling.upstreamProtocol))
  )
    return;
  const support = nativeToolSupport(
    profile,
    editForm.modelId,
    isVcpTextChannel
  );
  if ("warning" in support)
    return selectedToolDeliveryMode.value === "auto"
      ? "当前模型无法使用原生编排"
      : support.warning;
  if (toolCatalog.error.value || !toolCatalog.isReady() || !boundSkills.value)
    return;
  const catalog = getDiscoveredMethods();
  const authorize = createToolPreview(
    catalog,
    c,
    supportsVisualToolPreview(profile, editForm.modelId, vcp.config.wsUrl),
    boundSkills.value
  );
  const { primary, deferred } = nativeDirectory(
    catalog.map(authorize).filter((t) => t.methods.length),
    c,
    editForm.knowledgeAccess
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
        模型可用 JavaScript 串联已加载的 AIO
        方法，每次调用沿用各自的审批规则。首轮或按需加载后有支持编排的方法时，才会提供
        <code>orchestrate</code>。仅有桥接方法时无法使用。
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
      <div class="option" data-setting-id="delivery.injectToolPrompt">
        <strong>保底注入</strong>
        <el-switch
          v-model="config.autoInjectIfMacroMissing"
          :disabled="!canInjectToolPrompt"
          aria-label="保底注入"
        />
        <span>{{
          canInjectToolPrompt
            ? "缺少工具宏时，在对话历史前补入工具提示"
            : "预设自行管理工具提示"
        }}</span>
      </div>
      <p>
        在预设中用 <code>{{ toolPromptMacro }}</code> 加入工具说明，或用
        <code>{{ toolsParamMacro }}</code> 指定工具。
      </p>
      <el-alert
        v-if="
          isToolsMacroMissing &&
          (!canInjectToolPrompt || !config.autoInjectIfMacroMissing)
        "
        class="macro-warning-alert"
        type="warning"
        :closable="false"
        show-icon
        title="VCP 文本缺少工具调用说明"
      >
        <el-button
          v-if="canInjectToolPrompt"
          size="small"
          type="primary"
          @click="config.autoInjectIfMacroMissing = true"
          >立即开启保底注入</el-button
        >
        <el-button v-else link type="primary" @click="switchToPersonality"
          >前往编辑提示词</el-button
        >
      </el-alert>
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
