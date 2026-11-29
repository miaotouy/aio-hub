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
  <section class="media-agent-page" aria-labelledby="media-agent-heading">
    <div class="media-agent-content" v-loading="busy">
      <header>
        <h2 id="media-agent-heading">Agent 模型</h2>
        <p>
          为每类媒体选择生成模型。在角色的「工具调用」中可以开启对应的生成方法。
        </p>
      </header>
      <div v-if="error" class="media-agent-error" role="alert">
        <span>{{ error }}</span>
        <el-button v-if="hasPendingSave" size="small" @click="retry"
          >重试保存</el-button
        >
        <el-button size="small" @click="state.refresh(true)"
          >重新加载</el-button
        >
      </div>
      <el-form label-position="top">
        <div class="model-bindings">
          <el-form-item
            v-for="kind in MEDIA_AGENT_KINDS"
            :key="kind"
            :label="MEDIA_AGENT_MODELS[kind].label"
          >
            <div class="model-field">
              <LlmModelSelector
                :model-value="selection(kind)"
                :capabilities="{ [MEDIA_AGENT_MODELS[kind].capability]: true }"
                :clearable="false"
                :disabled="busy || !ready || hasPendingSave"
                placeholder="未绑定"
                @update:model-value="save(kind, $event)"
              />
              <el-button
                v-if="selection(kind)"
                text
                :disabled="busy || !ready || hasPendingSave"
                @click="save(kind, '')"
                >清空</el-button
              >
            </div>
            <el-button
              v-if="legacyCandidates[kind]"
              link
              type="primary"
              :disabled="busy || !ready || hasPendingSave"
              @click="save(kind, legacyCandidates[kind]!.value)"
              >沿用旧模型：{{ legacyCandidates[kind]!.label }}</el-button
            >
          </el-form-item>
        </div>
        <p v-if="hasLegacySelection" class="legacy-hint">
          确认新绑定后，可到对应角色核对生成方法和审批设置。
        </p>
        <div class="image-return">
          <el-switch
            :model-value="autoReturnImages"
            :disabled="busy || !ready || hasPendingSave"
            aria-label="自动将生成图片发给 Agent"
            @change="saveImageReturn($event === true)"
          />
          <div>
            <span>自动将生成图片发给 Agent</span>
            <p>
              关闭后，成品仍显示在聊天中。启用「文件交互工具 →
              查看资产媒体」的角色可凭资产 ID 按需看图。
            </p>
          </div>
        </div>
      </el-form>
    </div>
  </section>
</template>

<style scoped>
.media-agent-page {
  height: 100%;
  overflow: auto;
}
.media-agent-content {
  max-width: 880px;
  margin-inline: auto;
  padding: 24px;
}
h2 {
  margin: 0 0 6px;
  font-size: 20px;
}
p {
  margin: 0;
  color: var(--el-text-color-secondary);
  line-height: 1.6;
}
.model-bindings {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
  gap: 20px 24px;
  margin: 24px 0;
}
.model-bindings :deep(.el-form-item) {
  min-width: 0;
  margin: 0;
}
.model-field {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 8px;
}
.model-field :deep(.llm-model-selector) {
  flex: 1;
  min-width: 0;
}
.legacy-hint {
  margin-bottom: 16px;
}
.image-return {
  display: flex;
  align-items: baseline;
  gap: 12px;
  border-top: var(--border-width) solid var(--border-color);
  padding-top: 16px;
}
.media-agent-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
  color: var(--el-color-danger);
}
</style>
