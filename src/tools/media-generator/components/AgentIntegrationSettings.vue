<!-- Copyright 2026 miaotouy(Github@miaotouy) | SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onMounted } from "vue";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import { useBackendToolSettings } from "@/composables/useBackendToolSettings";
import { toolCatalog } from "@/services/tool-catalog";
import {
  MEDIA_AGENT_KINDS,
  MEDIA_AGENT_IMAGE_RETURN_SETTING,
  MEDIA_AGENT_MODELS,
  MEDIA_AGENT_TOOL_ID,
  type MediaAgentKind,
} from "@/shared/runtime/media-generation";

import { useLlmProfiles } from "@/composables/useLlmProfiles";
import type { AgentIntegrationConfig } from "../types";

const props = defineProps<{ legacyConfig: AgentIntegrationConfig }>();
const { enabledProfiles } = useLlmProfiles();
const hasLegacySelection = computed(() => {
  const config = props.legacyConfig;
  return (
    config.visibilityMode === "whitelist" ||
    config.blacklistModelIds.length > 0 ||
    config.profilePriority.length > 0 ||
    config.fastModelIds.length > 0 ||
    Object.keys(config.modelParamNotes).length > 0
  );
});
function legacyCandidate(kind: MediaAgentKind) {
  if (!hasLegacySelection.value || selection(kind)) return;
  const config = props.legacyConfig;
  const byPriority = new Map(
    config.profilePriority.map((id, index) => [id, index])
  );
  const profiles = [...enabledProfiles.value].sort(
    (a, b) =>
      (byPriority.get(a.id) ?? Infinity) - (byPriority.get(b.id) ?? Infinity)
  );
  const candidates = new Map<string, { label: string; value: string }>();
  for (const profile of profiles)
    for (const model of profile.models) {
      const visible =
        config.visibilityMode === "whitelist"
          ? config.whitelistModelIds.includes(model.id)
          : !config.blacklistModelIds.includes(model.id);
      if (
        visible &&
        model.capabilities?.[MEDIA_AGENT_MODELS[kind].capability] &&
        !candidates.has(model.id)
      )
        candidates.set(model.id, {
          label: `${profile.name} / ${model.name || model.id}`,
          value: `${profile.id}:${model.id}`,
        });
    }
  if (candidates.size === 1) return candidates.values().next().value;
}
const legacyCandidates = computed(() =>
  Object.fromEntries(
    MEDIA_AGENT_KINDS.map((kind) => [kind, legacyCandidate(kind)])
  )
);

const state = useBackendToolSettings(MEDIA_AGENT_TOOL_ID);
const { config, ready, error, hasPendingSave } = state;
const busy = computed(() => state.saving.value || state.loading.value);
const selection = (kind: MediaAgentKind) =>
  String(config.value.settings[kind] ?? "");
async function save(kind: MediaAgentKind, value: string) {
  if (
    !ready.value ||
    busy.value ||
    hasPendingSave.value ||
    selection(kind) === value
  )
    return;
  config.value.settings[kind] = value;
  if (await state.save()) void toolCatalog.refresh().catch(() => {});
}
const autoReturnImages = computed(
  () => config.value.settings[MEDIA_AGENT_IMAGE_RETURN_SETTING] !== false
);
async function saveImageReturn(value: boolean) {
  if (
    !ready.value ||
    busy.value ||
    hasPendingSave.value ||
    autoReturnImages.value === value
  )
    return;
  config.value.settings[MEDIA_AGENT_IMAGE_RETURN_SETTING] = value;
  await state.save();
}
async function retry() {
  if (await state.retry()) void toolCatalog.refresh().catch(() => {});
}
onMounted(state.initialize);
</script>

<template>
  <div class="media-agent-settings" v-loading="busy">
    <p class="media-agent-hint">
      为 Agent
      选择每类媒体的默认模型。留空时隐藏对应方法；选择后在角色的「工具调用」中启用需要的方法。
    </p>
    <p v-if="hasLegacySelection" class="media-agent-hint">
      旧版模型设置仍可用于参考。确认新绑定后，请到对应角色核对方法和审批设置。
    </p>
    <div v-if="error" class="media-agent-error">
      <span>{{ error }}</span>
      <el-button v-if="hasPendingSave" size="small" @click="retry"
        >重试保存</el-button
      >
      <el-button size="small" @click="state.refresh(true)">重新加载</el-button>
    </div>
    <template v-for="kind in MEDIA_AGENT_KINDS" :key="kind">
      <el-form-item :label="MEDIA_AGENT_MODELS[kind].label">
        <LlmModelSelector
          :model-value="selection(kind)"
          :capabilities="{ [MEDIA_AGENT_MODELS[kind].capability]: true }"
          :clearable="false"
          :disabled="busy || !ready || hasPendingSave"
          placeholder="未绑定"
          @update:model-value="save(kind, $event)"
        />
        <el-button
          text
          :disabled="busy || hasPendingSave || !selection(kind)"
          @click="save(kind, '')"
          >清空</el-button
        >
        <el-button
          v-if="legacyCandidates[kind]"
          text
          :disabled="busy || !ready || hasPendingSave"
          @click="save(kind, legacyCandidates[kind]!.value)"
          >沿用旧模型：{{ legacyCandidates[kind]!.label }}</el-button
        >
      </el-form-item>
      <el-form-item v-if="kind === 'image'" label="图片回送">
        <el-switch
          :model-value="autoReturnImages"
          :disabled="busy || !ready || hasPendingSave"
          aria-label="自动将生成图片发给 Agent"
          @change="saveImageReturn($event === true)"
        />
        <span class="image-return-label">自动将生成图片发给 Agent</span>
        <p class="image-return-hint">
          关闭后，成品照常显示在聊天中。角色启用「查看图片」后，Agent 可用结果
          ID 按需看图。
        </p>
      </el-form-item>
    </template>
  </div>
</template>

<style scoped>
.image-return-label {
  margin-inline-start: 8px;
}
.image-return-hint {
  flex-basis: 100%;
  line-height: 1.5;
  margin: 0;
  color: var(--el-text-color-secondary);
}
.media-agent-hint {
  margin: 0 0 16px;
  color: var(--el-text-color-secondary);
}
.media-agent-error {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  color: var(--el-color-danger);
}
</style>
