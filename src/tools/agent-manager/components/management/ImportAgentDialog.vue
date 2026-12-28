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
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useResizeObserver } from "@vueuse/core";
import {
  useAgentStore,
  type AgentImportPreflightResult,
  type ResolvedAgentToImport,
} from "@/tools/agent-manager/stores/agentStore";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { getPureModelId, parseModelCombo } from "@/utils/modelIdUtils";
import BaseDialog from "@/components/common/BaseDialog.vue";
import Avatar from "@/components/common/Avatar.vue";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import { TriangleAlert, ShieldAlert } from "lucide-vue-next";
import ToolApprovalModeSelect from "@/tools/tool-calling/components/ToolApprovalModeSelect.vue";
import { useUserProfileStore } from "@/tools/user-profile-manager/stores/userProfileStore";
import AgentPresetDetail from "./AgentPresetDetail.vue";
import AgentPresetPreview from "./AgentPresetPreview.vue";
import AgentImportResources from "./AgentImportResources.vue";
import { buildImportResources } from "./importResources";

const props = defineProps<{
  visible: boolean;
  preflightResult: AgentImportPreflightResult | null;
  loading?: boolean;
}>();

const emit = defineEmits<{
  "update:visible": [value: boolean];
  confirm: [
    resolvedAgents: ResolvedAgentToImport[],
    worldbookOptions: {
      bundledWorldbooks: Record<
        string,
        import("@/tools/agent-manager/types/agentImportExport").BundledWorldbook[]
      >;
      embeddedWorldbooks: Record<
        string,
        import("@/shared/worldbook/types").STWorldbook
      >;
    },
  ];
  cancel: [];
}>();

const { enabledProfiles } = useLlmProfiles();
const users = useUserProfileStore();
const store = useAgentStore();
void users.loadProfiles();
const showProblemsOnly = ref(false);
const batchModelValue = ref("");
const availableModels = computed(() => {
  const models = new Set<string>();
  for (const profile of enabledProfiles.value)
    for (const model of profile.models) models.add(`${profile.id}:${model.id}`);
  return models;
});
const avatarPreviewUrls = ref<Record<string, string>>({});

const selectedIndex = ref(0);
const expanded = ref(false);
const description = ref<HTMLElement>();
const clipped = ref(false);
useResizeObserver(description, () => {
  const el = description.value;
  if (el && !expanded.value) clipped.value = el.scrollHeight > el.clientHeight;
});

const revokeAvatarPreviews = () => {
  Object.values(avatarPreviewUrls.value).forEach(
    (url) => url.startsWith("blob:") && URL.revokeObjectURL(url)
  );
  avatarPreviewUrls.value = {};
};

const createAvatarPreviews = (result: AgentImportPreflightResult) => {
  revokeAvatarPreviews();
  const previews: Record<string, string> = {};
  result.agents.forEach((agent) => {
    const agentId = agent.id || "";
    const icon = agent.icon?.replace(/\\/g, "/") || "";
    if (!icon) return;
    const files = result.assets[agentId];
    const data = files?.[icon] ?? files?.[`assets/${icon}`];
    if (data instanceof ArrayBuffer)
      previews[agentId] = URL.createObjectURL(new Blob([data]));
    else if (
      !/[/:]/.test(icon) ||
      /^data:image\/(png|jpeg|gif|webp);base64,/i.test(icon)
    )
      previews[agentId] = icon;
  });
  avatarPreviewUrls.value = previews;
};

// 为每个导入的 Agent 创建解决方案的响应式数据
const resolvedAgents = ref<
  (ResolvedAgentToImport & {
    importBundledWorldbooks?: boolean;
    importEmbeddedWorldbook?: boolean;
  })[]
>([]);

const batch = computed(() => resolvedAgents.value.length > 1);
const approveAllAgents = computed(() =>
  resolvedAgents.value.filter(
    (agent) => agent.toolCallConfig?.approveAll === true
  )
);

const approvalNames = computed(() =>
  approveAllAgents.value.map((a) => a.displayName || a.name).join("、")
);

// 仅复制会编辑的嵌套配置，预设、开局列表和二进制资源保持只读。
function createDraft(result: AgentImportPreflightResult, index: number) {
  const agent = result.agents[index];
  const tempId = agent.id || "";
  const recommendation = result.modelRecommendations?.[tempId];

  // 尝试为不匹配的模型找一个可用的
  let finalProfileId = "";
  let finalModelId = agent.modelId || "";

  const recommendedProfile = recommendation?.profileId
    ? enabledProfiles.value.find((p) => p.id === recommendation.profileId)
    : undefined;
  const recommendedModel = recommendedProfile?.models.find(
    (m) => m.id === recommendation?.modelId
  );

  if (
    agent.subAgentConfig?.modelBindingMode === "inherit_caller" &&
    !agent.modelId
  ) {
    finalModelId = "";
  } else if (recommendedProfile && recommendation?.reason === "vcp-host") {
    finalProfileId = recommendedProfile.id;
    finalModelId =
      recommendedModel?.id ||
      recommendedProfile.models[0]?.id ||
      getPureModelId(agent.modelId);
  } else if (recommendedProfile && recommendedModel) {
    finalProfileId = recommendedProfile.id;
    finalModelId = recommendedModel.id;
  } else {
    // 处理 modelId 可能包含 profileId 前缀的情况
    const targetModelId = getPureModelId(agent.modelId);

    // 查找本地是否有匹配的模型（即使 modelId 相同，profileId 也可能不同，需要重新匹配）
    const matchedProfile = enabledProfiles.value.find((p) =>
      p.models.some((m) => m.id === targetModelId)
    );

    if (matchedProfile) {
      finalProfileId = matchedProfile.id;
      finalModelId = targetModelId; // 确保使用纯净的 modelId
    } else {
      // 找不到匹配的模型（无论是标记为 unmatched 还是单纯没找到），回退到默认第一个
      const firstProfile = enabledProfiles.value[0];
      if (firstProfile && firstProfile.models.length > 0) {
        finalProfileId = firstProfile.id;
        finalModelId = firstProfile.models[0].id;
      }
    }
  }

  return {
    ...agent,
    toolCallConfig: agent.toolCallConfig && { ...agent.toolCallConfig },
    finalProfileId,
    finalModelId,
    overwriteExisting: false,
    importBundledWorldbooks: !!(
      result.bundledWorldbooks && result.bundledWorldbooks[tempId]
    ),
    importEmbeddedWorldbook: !!(
      result.embeddedWorldbooks && result.embeddedWorldbooks[tempId]
    ),
  };
}
const lostBindings = new Set<number>();
function resetDraft(index: number) {
  lostBindings.delete(index);
  if (props.preflightResult)
    resolvedAgents.value[index] = createDraft(props.preflightResult, index);
}

const dependencies = computed(() =>
  (props.preflightResult?.agents ?? []).map((agent) => {
    const { assetDependencies = [], assetNamespace } = agent;
    const owners = new Map(assetDependencies.map((dep) => [dep.agentId, dep]));
    for (const message of agent.presetMessages ?? []) {
      for (const { binding } of message.presetAttachments ?? []) {
        if (
          binding &&
          binding.agentId !== assetNamespace?.agentId &&
          !owners.has(binding.agentId)
        )
          owners.set(binding.agentId, binding);
      }
    }
    return [...owners.values()]
      .map(
        (owner) =>
          [owner.name, owner.shortId].filter(Boolean).join(" · ") || "未知角色"
      )
      .join("、");
  })
);
type BookCheck = { isDuplicate: boolean; hasNameConflict: boolean };
function bookStatus(check?: BookCheck) {
  if (check?.isDuplicate) return "复用已有世界书";
  if (check?.hasNameConflict) return "同名，自动重命名";
  return "";
}
const displayName = (agent: ResolvedAgentToImport) =>
  agent.displayName?.trim() || agent.name;
const entries = computed(() => {
  const result = props.preflightResult;
  if (!result) return [];
  const unmatched = new Set(result.unmatchedModels.map((m) => m.agentIndex));
  const names = new Set(store.agents.map((a) => a.displayName || a.name));
  const duplicates = new Set<string>();
  for (const agent of resolvedAgents.value) {
    const name = displayName(agent);
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return resolvedAgents.value.map((agent, index) => {
    const id = agent.id || "";
    const source = result.sourceMeta?.[id];
    const checks = result.worldbookConflicts?.[id];
    const inherited =
      agent.subAgentConfig?.modelBindingMode === "inherit_caller" &&
      !agent.modelId;
    const missingModel =
      !inherited &&
      !availableModels.value.has(
        `${agent.finalProfileId}:${agent.finalModelId}`
      );
    const recommendation = result.modelRecommendations?.[id];
    const duplicate = duplicates.has(displayName(agent));
    const issues = [
      duplicate && "显示名称重复",
      agent.toolCallConfig?.approveAll && "不审批",
      missingModel
        ? "待选择模型"
        : unmatched.has(index) &&
          (agent.modelId ? "原模型未匹配" : "缺少原模型"),
      source?.warnings?.length && "来源告警",
      dependencies.value[index] && "外部素材",
      (checks?.bundled.some(bookStatus) || bookStatus(checks?.embedded)) &&
        "世界书重名",
    ].filter(Boolean);
    const files = result.assets[id] || {};
    return {
      agent,
      index,
      issues,
      inherited,
      source,
      checks,
      files,
      avatar: avatarPreviewUrls.value[id] || "",
      name: displayName(agent),
      duplicate,
      bundled: result.bundledWorldbooks?.[id],
      embedded: result.embeddedWorldbooks?.[id],
      missingModel,
      modelNote:
        recommendation?.note ||
        (recommendation &&
          {
            "vcp-host": "按 VCP 连接推荐",
            "exact-model": "按模型名匹配",
            fallback: "推荐默认模型",
          }[recommendation.reason]),
      unmatched: unmatched.has(index),
    };
  });
});
const duplicateNames = computed(() =>
  entries.value.some((entry) => entry.duplicate)
);
const missingModels = computed(() =>
  entries.value.filter((entry) => entry.missingModel)
);
const problems = computed(() =>
  entries.value.filter((entry) => entry.issues.length)
);
watch(showProblemsOnly, (filtering) => {
  if (
    filtering &&
    problems.value.length &&
    !entries.value[selectedIndex.value]?.issues.length
  )
    selectedIndex.value = problems.value[0].index;
});
// 保留正在编辑的角色，避免冲突消失的第一个按键卸载输入框。
const displayEntries = computed(() =>
  showProblemsOnly.value
    ? entries.value.filter(
        (entry) => entry.issues.length || entry.index === selectedIndex.value
      )
    : entries.value
);
const current = computed(
  () =>
    displayEntries.value.find((entry) => entry.index === selectedIndex.value) ??
    displayEntries.value[0]
);
const resources = computed(() => {
  const entry = current.value;
  if (!entry) return;
  const result = buildImportResources(entry.agent, entry.files);
  return result.sections.length ? result : undefined;
});
const batchTargets = computed(() =>
  (showProblemsOnly.value ? problems.value : entries.value).filter(
    (entry) => !entry.inherited
  )
);
watch(
  () => current.value?.index,
  () => {
    expanded.value = false;
  }
);

function setModel(agent: ResolvedAgentToImport, value: string) {
  [agent.finalProfileId, agent.finalModelId] = parseModelCombo(value);
}
function applyBatchModel() {
  if (!availableModels.value.has(batchModelValue.value)) return;
  for (const { agent } of batchTargets.value)
    setModel(agent, batchModelValue.value);
  batchModelValue.value = "";
}

watch(
  () => props.preflightResult,
  (result) => {
    lostBindings.clear();
    selectedIndex.value = 0;
    showProblemsOnly.value = false;
    batchModelValue.value = "";
    resolvedAgents.value =
      result?.agents.map((_, i) => createDraft(result, i)) ?? [];
    if (result) createAvatarPreviews(result);
    else revokeAvatarPreviews();
  },
  { immediate: true }
);

watch(
  () => problems.value.length,
  (count) => {
    if (!count) showProblemsOnly.value = false;
  }
);
// 渠道异步到达时补齐初始模型；已选绑定失效时请用户重选，保留其它编辑。
watch(availableModels, (models) => {
  if (!models.has(batchModelValue.value)) batchModelValue.value = "";
  const result = props.preflightResult;
  if (!result) return;
  resolvedAgents.value.forEach((agent, index) => {
    if (!agent.finalProfileId) {
      if (lostBindings.has(index)) return;
      const { finalProfileId, finalModelId } = createDraft(result, index);
      Object.assign(agent, { finalProfileId, finalModelId });
    } else if (!models.has(`${agent.finalProfileId}:${agent.finalModelId}`)) {
      lostBindings.add(index);
      agent.finalProfileId = agent.finalModelId = "";
    }
  });
});
onBeforeUnmount(revokeAvatarPreviews);

const handleConfirm = () => {
  if (
    !props.preflightResult ||
    duplicateNames.value ||
    missingModels.value.length ||
    props.loading
  )
    return;

  // 根据用户选择过滤世界书数据
  const filteredBundledWorldbooks: Record<
    string,
    import("@/tools/agent-manager/types/agentImportExport").BundledWorldbook[]
  > = {};
  const filteredEmbeddedWorldbooks: Record<
    string,
    import("@/shared/worldbook/types").STWorldbook
  > = {};

  // 将 UI 层的选项应用回数据结构
  const finalResolved = resolvedAgents.value.map((agent) => {
    const { importBundledWorldbooks, importEmbeddedWorldbook, ...rest } = agent;
    const agentId = agent.id || "";

    // 根据用户选择决定是否包含世界书
    if (
      importBundledWorldbooks &&
      props.preflightResult?.bundledWorldbooks?.[agentId]
    ) {
      filteredBundledWorldbooks[agentId] =
        props.preflightResult.bundledWorldbooks[agentId];
    }

    if (
      importEmbeddedWorldbook &&
      props.preflightResult?.embeddedWorldbooks?.[agentId]
    ) {
      filteredEmbeddedWorldbooks[agentId] =
        props.preflightResult.embeddedWorldbooks[agentId];
    }

    if (rest.displayName !== undefined)
      rest.displayName = rest.displayName?.trim() || undefined;
    return rest;
  });

  emit("confirm", finalResolved, {
    bundledWorldbooks: filteredBundledWorldbooks,
    embeddedWorldbooks: filteredEmbeddedWorldbooks,
  });
};

const handleCancel = () => {
  emit("update:visible", false);
  emit("cancel");
};
</script>

<template>
  <BaseDialog
    :model-value="visible"
    @update:model-value="$emit('update:visible', $event)"
    title="导入智能体预检"
    :width="batch ? '960px' : '660px'"
    height="min(740px, 88vh)"
    :close-on-backdrop-click="!loading"
    content-class="agent-import-content"
  >
    <template #content>
      <div v-if="batch" class="batch-tools">
        <el-checkbox v-model="showProblemsOnly" :disabled="!problems.length">
          仅看需确认 ({{ problems.length }})
        </el-checkbox>
        <LlmModelSelector
          v-model="batchModelValue"
          placeholder="批量选择模型"
          :capabilities="{ embedding: false, rerank: false }"
          :disabled="!batchTargets.length"
        />
        <el-button
          :disabled="!batchModelValue || !batchTargets.length"
          @click="applyBatchModel"
        >
          应用到 {{ batchTargets.length }} 个角色
        </el-button>
      </div>
      <div v-if="current" class="workspace" :class="{ batch }">
        <nav v-if="batch" aria-label="待导入的智能体">
          <button
            v-for="entry in displayEntries"
            :key="entry.index"
            type="button"
            :aria-pressed="entry.index === current.index"
            @click="selectedIndex = entry.index"
          >
            <Avatar
              :src="entry.avatar"
              :alt="entry.name"
              :size="38"
              :radius="8"
            />
            <span class="entry">
              <strong>{{ entry.name }}</strong>
              <small
                v-if="entry.issues.length"
                :title="entry.issues.join('、')"
              >
                <TriangleAlert :size="13" />{{ entry.issues.join(" · ") }}
              </small>
              <small v-else>{{
                entry.inherited
                  ? "继承调用方模型"
                  : entry.agent.finalModelId || "可直接导入"
              }}</small>
            </span>
          </button>
        </nav>
        <AgentPresetDetail
          :key="current.index"
          :config="current.agent"
          :avatar="current.avatar"
          :resource-count="resources?.rows.length"
        >
          <template #action>
            <el-button
              link
              type="primary"
              :disabled="loading"
              title="重置此角色的全部预检选项，包括模型与世界书"
              @click="resetDraft(current.index)"
              >重置此角色</el-button
            >
          </template>
          <template #meta>
            <span
              v-if="
                current.agent.displayName &&
                current.agent.displayName !== current.agent.name
              "
            >
              {{ current.agent.name }}
            </span>
            <span v-if="current.agent.assetNamespace?.shortId">{{
              current.agent.assetNamespace.shortId
            }}</span>
            <span class="source" :title="current.source?.originalPath">
              {{
                current.source?.sourceLabel ||
                current.source?.source ||
                "AIO Hub"
              }}
              <template
                v-if="
                  current.source?.originalId || current.source?.originalPath
                "
              >
                ·
                {{
                  current.source.originalId || current.source.originalPath
                }}</template
              >
            </span>
          </template>
          <template #resources>
            <AgentImportResources
              v-if="resources"
              :resources="resources"
              :files="current.files"
            />
          </template>
          <template #overview>
            <div class="overview">
              <div v-if="current.agent.description">
                <p
                  ref="description"
                  class="description"
                  :class="{ clamped: !expanded }"
                >
                  {{ current.agent.description }}
                </p>
                <el-button
                  v-if="clipped || expanded"
                  type="primary"
                  link
                  :aria-expanded="expanded"
                  @click="expanded = !expanded"
                  >{{ expanded ? "收起介绍" : "展开介绍" }}</el-button
                >
              </div>
              <div
                v-if="
                  current.source?.warnings?.length ||
                  dependencies[current.index]
                "
                class="warning"
              >
                <TriangleAlert :size="17" />
                <div>
                  <p v-for="warning in current.source?.warnings" :key="warning">
                    {{ warning }}
                  </p>
                  <p v-if="dependencies[current.index]">
                    外部素材来自
                    {{
                      dependencies[current.index]
                    }}。导入后可在「角色资产」中授权，缺失的附件请在预设消息里重选。
                  </p>
                </div>
              </div>
              <div v-if="resources?.summary" class="setting">
                <strong>角色资产</strong>
                <span>{{ resources.summary }}</span>
              </div>
              <div class="setting">
                <strong>显示名称</strong>
                <div class="choice">
                  <el-input
                    v-model="current.agent.displayName"
                    aria-label="显示名称"
                    :placeholder="current.agent.name"
                    clearable
                    maxlength="512"
                  />
                  <small v-if="current.duplicate" class="duplicate"
                    >已有同名角色，请换一个显示名称</small
                  >
                  <small v-else
                    >角色名与宏仍用「{{ current.agent.name }}」</small
                  >
                </div>
              </div>
              <div class="setting">
                <strong>使用模型</strong>
                <span v-if="current.inherited">继承调用方模型</span>
                <div v-else class="choice">
                  <LlmModelSelector
                    :clearable="false"
                    :model-value="
                      current.agent.finalProfileId
                        ? `${current.agent.finalProfileId}:${current.agent.finalModelId}`
                        : ''
                    "
                    :capabilities="{ embedding: false, rerank: false }"
                    @update:model-value="setModel(current.agent, $event)"
                  />
                  <small
                    v-if="
                      current.unmatched ||
                      current.modelNote ||
                      current.agent.modelId !== current.agent.finalModelId
                    "
                  >
                    <template v-if="current.unmatched">
                      <TriangleAlert :size="14" />
                      {{
                        current.agent.modelId
                          ? `本地未找到原模型 ${current.agent.modelId}`
                          : "原配置未指定模型"
                      }}
                    </template>
                    <template v-else
                      >原模型 {{ current.agent.modelId || "未指定" }}</template
                    >
                    <template v-if="current.modelNote">
                      · {{ current.modelNote }}</template
                    >
                  </small>
                </div>
              </div>
              <div v-if="current.agent.toolCallConfig" class="setting">
                <strong>工具调用</strong>
                <div class="tool-options">
                  <el-switch
                    v-model="current.agent.toolCallConfig.enabled"
                    aria-label="启用工具调用"
                  />
                  <span>审批模式</span>
                  <ToolApprovalModeSelect
                    :config="current.agent.toolCallConfig"
                    @change="
                      Object.assign(current.agent.toolCallConfig, $event)
                    "
                  />
                </div>
              </div>
              <div class="setting">
                <strong>用户档案</strong>
                <el-select
                  v-model="current.agent.userProfileId"
                  aria-label="用户档案"
                  clearable
                  placeholder="跟随全局设置"
                >
                  <el-option
                    v-for="profile in users.enabledProfiles"
                    :key="profile.id"
                    :label="profile.name"
                    :value="profile.id"
                  />
                </el-select>
              </div>
              <div
                v-if="
                  current.agent.greetings && current.agent.greetings.length > 1
                "
                class="setting"
              >
                <strong>默认开局</strong>
                <el-select
                  v-model="current.agent.defaultGreetingId"
                  aria-label="默认开局"
                  clearable
                  placeholder="第一条开局"
                >
                  <el-option
                    v-for="(g, i) in current.agent.greetings"
                    :key="g.id"
                    :value="g.id"
                    :label="g.name || '开局 ' + (i + 1)"
                  />
                </el-select>
              </div>
              <div
                v-if="current.bundled?.length || current.embedded"
                class="setting"
              >
                <strong>世界书</strong>
                <div>
                  <template v-if="current.bundled?.length">
                    <el-checkbox v-model="current.agent.importBundledWorldbooks"
                      >导入随包世界书 ({{
                        current.bundled.length
                      }})</el-checkbox
                    >
                    <div
                      v-for="(book, i) in current.bundled"
                      :key="book.id"
                      class="book"
                    >
                      {{ book.name }}
                      <small v-if="current.agent.importBundledWorldbooks">{{
                        bookStatus(current.checks?.bundled[i])
                      }}</small>
                    </div>
                  </template>
                  <template v-if="current.embedded">
                    <el-checkbox v-model="current.agent.importEmbeddedWorldbook"
                      >导入内嵌世界书</el-checkbox
                    >
                    <div class="book">
                      {{ current.embedded.metadata?.name }}
                      <small v-if="current.agent.importEmbeddedWorldbook">{{
                        bookStatus(current.checks?.embedded)
                      }}</small>
                    </div>
                  </template>
                </div>
              </div>
              <details>
                <summary>角色配置</summary>
                <AgentPresetPreview :config="current.agent" section="配置" />
              </details>
            </div>
          </template>
        </AgentPresetDetail>
      </div>
      <el-empty v-else description="未检测到有效的智能体导出文件" />
    </template>

    <template #footer>
      <div class="footer">
        <div v-if="approveAllAgents.length" class="warning" role="alert">
          <ShieldAlert :size="19" />
          <div>
            <strong>工具审批模式为「不审批」</strong>
            <span v-if="batch" class="warning-names" :title="approvalNames">
              · {{ approvalNames }}
            </span>
            <p>
              已授权的工具调用可跳过通用审批直接执行，底层禁止规则仍会拦截。可在「概览
              → 工具调用」中更改审批模式。
            </p>
          </div>
        </div>
        <div class="actions">
          <small v-if="duplicateNames" class="duplicate" role="status"
            >请修改重复的显示名称</small
          >
          <small v-else-if="missingModels.length" role="status">
            {{ missingModels.length }}
            个智能体待选模型，请先在渠道管理中启用模型
          </small>
          <small v-else-if="batch">共导入 {{ entries.length }} 个智能体</small>
          <el-button @click="handleCancel" :disabled="loading">取消</el-button>
          <el-button
            type="primary"
            @click="handleConfirm"
            :disabled="
              !entries.length ||
              duplicateNames ||
              !!missingModels.length ||
              loading
            "
            :loading="loading"
          >
            {{
              approveAllAgents.length ? "确认导入并保留审批模式" : "确认导入"
            }}
          </el-button>
        </div>
      </div>
    </template>
  </BaseDialog>
</template>
<style scoped>
:global(.dialog-content.agent-import-content) {
  display: flex;
  flex-direction: column;
  gap: 16px;
  container-type: inline-size;
  color: var(--text-color);
}
.batch-tools,
.actions,
.warning,
nav button {
  display: flex;
  align-items: center;
  gap: 12px;
}
.batch-tools .llm-model-selector {
  flex: 1;
  min-width: 0;
}
.batch-tools .el-checkbox {
  min-width: 226px;
}
.workspace {
  flex: 1;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  min-height: 0;
  font-size: 14px;
}
.batch {
  grid-template-columns: 218px minmax(0, 1fr);
  gap: 20px;
}
nav {
  overflow: auto;
  padding-right: 12px;
  border-right: 1px solid var(--border-color);
}
nav button {
  color: inherit;
  font: inherit;
  width: 100%;
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 8px;
  padding: 10px;
  gap: 10px;
  text-align: left;
}
nav button:hover {
  background: color-mix(in srgb, var(--primary-color) 7%, transparent);
}
nav button[aria-pressed="true"] {
  border-color: color-mix(in srgb, var(--primary-color) 55%, transparent);
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
}
.entry {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.entry > *,
.source {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.overview {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  line-height: 1.65;
}
p {
  margin: 0;
}
.description {
  white-space: pre-wrap;
}
.clamped {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}
.setting {
  display: grid;
  grid-template-columns: 78px minmax(0, 1fr);
  gap: 12px;
  align-items: baseline;
}
.setting > strong {
  line-height: 32px;
}
.tool-options {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
}
small.duplicate {
  color: var(--el-color-danger);
}
.choice {
  display: grid;
  gap: 6px;
  grid-template-columns: minmax(0, 1fr);
}
small {
  font-size: 13px;
  color: var(--text-color-secondary);
}
.entry small {
  font-size: 12px;
}
small svg,
.warning svg {
  color: var(--el-color-warning);
  vertical-align: -2px;
  margin-right: 4px;
  flex-shrink: 0;
}
.warning {
  align-items: flex-start;
  gap: 6px;
  font-size: 13px;
  color: var(--text-color);
  line-height: 1.6;
  border-radius: 8px;
  padding: 10px 12px;
  background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
  overflow-wrap: anywhere;
}
.book {
  padding-left: 22px;
  font-size: 13px;
}
.book small:not(:empty) {
  margin-left: 8px;
}
details {
  border-top: 1px solid var(--border-color);
  padding-top: 8px;
}
summary {
  cursor: pointer;
  color: var(--text-color-secondary);
}
.footer {
  width: 100%;
  min-width: 0;
}
.footer .warning > div {
  min-width: 0;
}
.warning-names {
  display: inline-block;
  max-width: calc(100% - 148px);
  vertical-align: bottom;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.footer .warning {
  margin-bottom: 14px;
  max-height: 18vh;
  overflow: auto;
}
.actions {
  justify-content: flex-end;
  flex-wrap: wrap;
}
.actions small {
  margin-right: auto;
}
.actions .el-button {
  margin: 0;
}
@media (max-height: 760px) {
  .workspace :deep(.preview-scroll:not(.resource-tab)) {
    overflow: visible;
    flex-shrink: 0;
  }
}
@container (max-width: 760px) {
  .batch {
    grid-template-columns: 176px minmax(0, 1fr);
    gap: 14px;
  }
  nav {
    padding-right: 8px;
  }
  nav button {
    padding: 8px 6px;
    gap: 6px;
  }
  .batch-tools .el-checkbox {
    min-width: 178px;
  }
}
@container (max-width: 620px) {
  .batch {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    gap: 12px;
  }
  nav {
    display: flex;
    border: none;
    padding: 0;
  }
  nav button {
    width: auto;
    max-width: 190px;
    flex: none;
    padding: 6px;
  }
  .batch-tools {
    flex-wrap: wrap;
    gap: 6px;
  }
  .batch-tools .el-checkbox {
    min-width: auto;
  }
  .batch-tools .llm-model-selector {
    min-width: 130px;
  }
}
@container (max-width: 440px) {
  .setting {
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
  }
}
</style>
