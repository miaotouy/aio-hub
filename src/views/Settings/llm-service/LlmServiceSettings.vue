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
import { ref, computed, onMounted, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { channelManagerPath } from "@/tools/channel-manager/navigation";
import { chatModels } from "@/composables/chatModels";
import {
  ExternalLink,
  Plus,
  ChevronDown,
  FileDown,
  FileUp,
  Info,
  Terminal,
} from "lucide-vue-next";
import { useElementSize } from "@vueuse/core";
import ProfileSidebar from "../shared/ProfileSidebar.vue";
import ProfileEditor from "../shared/ProfileEditor.vue";
import ModelList from "./components/ModelList.vue";
import { remapVirtualChannelReferences } from "@/utils/llm-virtual-profile";
import VirtualChannelEditor from "./components/VirtualChannelEditor.vue";
import ModelProbeDialog from "./components/ModelProbeDialog.vue";
import ModelFetcherDialog from "./components/ModelFetcherDialog.vue";
import ModelEditDialog from "./components/ModelEditDialog.vue";
import BatchAddModelDialog from "./components/BatchAddModelDialog.vue";
import BatchRouteBindingDialog from "./components/BatchRouteBindingDialog.vue";
import CreateProfileDialog from "./components/CreateProfileDialog.vue";
import ConfigImportDialog from "./components/ConfigImportDialog.vue";
import CustomHeadersEditor from "./components/CustomHeadersEditor.vue";
import CustomEndpointsEditor from "./components/CustomEndpointsEditor.vue";
import MultiKeyManagerDialog from "./components/MultiKeyManagerDialog.vue";
import LlmServiceInfoDialog from "./components/LlmServiceInfoDialog.vue";
import LlmProfileExportDialog from "./components/LlmProfileExportDialog.vue";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { getProviderTypeIconPath, providerTypes } from "@/config/llm-providers";
import { PRESET_ICONS } from "@/config/preset-icons";
import {
  generateLlmApiEndpointPreview,
  getLlmEndpointHint,
} from "@/utils/llm-api-url";
import type {
  ChannelToolHandling,
  LlmModelInfo,
  LlmProfile,
} from "@/types/llm-profiles";
import type { ModelRouteBinding } from "@aiohub/llm-core";
import type { ProbeRouteApplication } from "./probe/route-application";
import { useModelMetadata } from "@/composables/useModelMetadata";
import { useProfileEditor } from "./composables/useProfileEditor";
import { useModelEditor } from "./composables/useModelEditor";
import { useConnectionTest } from "./composables/useConnectionTest";
import type { ParsedLlmProfileDraft } from "@/utils/llm-config-import";
import { findPresetModel } from "./utils/model-preset-lookup";
import { customMessage } from "@/utils/customMessage";
import { resolveChannelToolHandling } from "@/shared/chat/channel-tool-handling";
import { useVcpStore } from "@/tools/vcp-connector/stores/vcpConnectorStore";

// ─── Composables ───
const {
  profiles,
  selectedProfileId,
  selectedProfile,
  editForm,
  apiKeyInput,
  currentConfigFields,
  updateProfilesOrder,
  saveProfile,
  getProviderTypeInfo,
  updateApiKeys,
  selectProfile,
  createNewProfile,
  createFromPresetTemplate,
  generateId,
  handleDelete,
  handleToggle,
  resetBaseUrl,
  saveCurrentProfile,
  refreshCurrentProfile,
  saveError,
  saveConflict,
  isSaving,
  isDirty,
} = useProfileEditor();

const {
  showModelDialog,
  editingModel,
  isEditingModel,
  showBatchAddDialog,
  showModelFetcherDialog,
  fetchedModels,
  fetchedRawResponse,
  isFetchingModels,
  addModel,
  editModel,
  handleSaveModel,
  deleteModel,
  deleteModelGroup,
  clearAllModels,
  fetchModels,
  handleAddModels,
  handleRemoveModels,
  applyModelRoutes,
} = useModelEditor(editForm, selectedProfile);

const {
  isTestingConnection,
  isBatchTesting,
  modelTestLoading,
  keyTestLoading,
  modelListResult,
  modelProbeResults,
  batchProgress,
  testConnection,
  handleTestModel,
  handleTestKey,
  handleBatchTestKeys,
  isKeyBatchTesting,
  cancelKeyBatchTest,
  handleBatchTestModels,
  cancelBatchTest,
} = useConnectionTest(editForm, selectedProfile);

const showModelProbeDialog = ref(false);
const modelProbeInitialId = ref<string>();
const showBatchRouteDialog = ref(false);

const openModelProbeDialog = (model?: LlmModelInfo) => {
  modelProbeInitialId.value = model?.id;
  showModelProbeDialog.value = true;
};

// 将用户确认的探测结果写入模型路由（source: probe）
const handleApplyProbeResults = (applications: ProbeRouteApplication[]) => {
  const applied = applyModelRoutes(applications);
  if (applied > 0) {
    customMessage.success(`已应用 ${applied} 个模型的检查结果`);
  }
};

// 批量设置 Chat 请求协议（source: manual）
const handleBatchRouteConfirm = (binding: ModelRouteBinding) => {
  const applied = applyModelRoutes(
    editForm.value.models.map((model) => ({
      modelId: model.id,
      operation: "chat" as const,
      binding,
    }))
  );
  if (applied > 0) {
    customMessage.success(`已为 ${applied} 个模型设置 Chat 请求协议`);
  }
};

watch(
  () => selectedProfile.value?.id,
  () => {
    showModelProbeDialog.value = false;
    modelProbeInitialId.value = undefined;
  }
);

// ─── 图标 ───
const { getDisplayIconPath, getIconPath, materializeModel } =
  useModelMetadata();

const getProviderIcon = (profile: LlmProfile) => {
  if (profile.icon) {
    return getDisplayIconPath(profile.icon);
  }
  const iconPath =
    getProviderTypeIconPath(profile.type) ?? getIconPath("", profile.type);
  return iconPath ? getDisplayIconPath(iconPath) : null;
};

const showPresetIconDialog = ref(false);
const vcpConnector = useVcpStore();
const resolvedToolHandling = computed(() =>
  resolveChannelToolHandling(editForm.value, vcpConnector.config.wsUrl)
);

type ToolHandlingPreset =
  "auto" | "aio-local" | "transparent-native" | "vcp-text" | "upstream-native";

const toolHandlingPresets: Record<
  Exclude<ToolHandlingPreset, "auto">,
  ChannelToolHandling
> = {
  "aio-local": { callConsumer: "aio", upstreamProtocol: "none" },
  "transparent-native": {
    callConsumer: "aio",
    upstreamProtocol: "transparent",
  },
  "vcp-text": {
    callConsumer: "upstream",
    upstreamProtocol: "vcp-text",
    aioDistributedExposure: "unknown",
  },
  "upstream-native": {
    callConsumer: "upstream",
    upstreamProtocol: "provider-native",
  },
};

const toolHandlingPreset = computed<ToolHandlingPreset>({
  get: () => {
    const handling = editForm.value.toolHandling;
    if (!handling) return "auto";

    if (
      handling.callConsumer === "aio" &&
      handling.upstreamProtocol === "none"
    ) {
      return "aio-local";
    }
    if (
      handling.callConsumer === "aio" &&
      handling.upstreamProtocol === "transparent"
    ) {
      return "transparent-native";
    }
    if (
      handling.callConsumer === "upstream" &&
      handling.upstreamProtocol === "vcp-text"
    ) {
      return "vcp-text";
    }
    if (
      handling.callConsumer === "upstream" &&
      handling.upstreamProtocol === "provider-native"
    ) {
      return "upstream-native";
    }
    return "auto";
  },
  set: (preset) => {
    if (preset === "auto") {
      delete editForm.value.toolHandling;
      return;
    }
    editForm.value.toolHandling = {
      ...toolHandlingPresets[preset],
      evidence: "explicit",
    };
  },
});

const distributedExposure = computed({
  get: () => editForm.value.toolHandling?.aioDistributedExposure ?? "unknown",
  set: (
    exposure: NonNullable<ChannelToolHandling["aioDistributedExposure"]>
  ) => {
    if (toolHandlingPreset.value === "vcp-text" && editForm.value.toolHandling)
      editForm.value.toolHandling = {
        ...editForm.value.toolHandling,
        aioDistributedExposure: exposure,
      };
  },
});

const selectPresetIcon = (icon: any) => {
  editForm.value.icon = icon.path;
  showPresetIconDialog.value = false;
};

const openProviderIconSelector = () => {
  showPresetIconDialog.value = true;
};

// ─── 路由参数处理 ───
const route = useRoute();

const handleProfileIdParam = () => {
  const profileId = route.query.profileId as string | undefined;
  if (profileId && profiles.value.some((p) => p.id === profileId)) {
    selectProfile(profileId);
  }
};

onMounted(() => {
  handleProfileIdParam();
});

watch(
  () => route.query.profileId,
  () => handleProfileIdParam()
);

// 监听 profiles 加载，一旦加载完成且有 profileId 参数，则进行选中
watch(
  () => profiles.value.length,
  (newCount) => {
    if (newCount > 0 && route.query.profileId) {
      handleProfileIdParam();
    }
  },
  { immediate: true }
);

// ─── 响应式布局 ───
const containerRef = ref<HTMLElement | null>(null);
const editorContainerRef = ref<HTMLElement | null>(null);
const { width: containerWidth } = useElementSize(containerRef);
const { width: editorWidth } = useElementSize(editorContainerRef);

const isNarrow = computed(
  () => containerWidth.value > 0 && containerWidth.value < 850
);
const isEditorNarrow = computed(
  () => editorWidth.value > 0 && editorWidth.value < 760
);
const formLabelPosition = computed(() =>
  isNarrow.value || isEditorNarrow.value ? "top" : "left"
);
// ─── 对话框状态 ───
const showCreateProfileDialog = ref(false);
const showCustomHeadersDialog = ref(false);
const showCustomEndpointsDialog = ref(false);
const showMultiKeyManager = ref(false);
const showLlmServiceInfoDialog = ref(false);
const showConfigImportForEdit = ref(false);
const showProfileExportDialog = ref(false);
const exportSelectedProfileId = ref<string | null>(null);
const createProfileInitialMode = ref<"preset" | "import">("preset");

const openExportDialog = (profileId: string | null) => {
  exportSelectedProfileId.value = profileId;
  showProfileExportDialog.value = true;
};

const router = useRouter();
const initialCategory = ref<"all" | "direct" | "local">("all");
const origin = computed(() =>
  route.path === channelManagerPath &&
  ["chat", "agent", "guide"].includes(String(route.query.from))
    ? route.query.from
    : undefined
);
const hasChatModel = computed(
  () => chatModels(profiles.value.filter((p) => p.enabled)).length > 0
);
async function returnToSource() {
  const from = origin.value;
  if (
    !from ||
    !(await saveCurrentProfile()) ||
    isDirty.value ||
    origin.value !== from
  )
    return;
  if (from === "guide") return router.push("/interactive-guide");
  const query = hasChatModel.value
    ? from === "agent"
      ? { resumeAgent: "1" }
      : { chooseModel: "1" }
    : {};
  return router.push({ path: "/llm-chat", query });
}
const handleAddClick = () => {
  initialCategory.value = "all";
  createProfileInitialMode.value = "preset";
  showCreateProfileDialog.value = true;
};

const handleAddCommand = (command: string) => {
  if (command === "virtual") {
    createNewProfile(true);
  } else if (command === "standard") {
    handleAddClick();
  }
};

const handleImportClick = () => {
  createProfileInitialMode.value = "import";
  showCreateProfileDialog.value = true;
};

watch(
  () => route.fullPath,
  () => {
    const { setup, ...query } = route.query;
    if (
      route.path !== channelManagerPath ||
      route.query.tab !== "llm-service" ||
      typeof setup !== "string"
    )
      return;
    if (setup === "import") handleImportClick();
    else if (["local", "cloud", "compatible", "preset"].includes(setup)) {
      handleAddClick();
      initialCategory.value =
        setup === "local" ? "local" : setup === "cloud" ? "direct" : "all";
    }
    void router.replace({ path: route.path, query });
  },
  { immediate: true }
);

const profilesForExport = computed(() =>
  profiles.value.map((profile) =>
    profile.id === selectedProfileId.value
      ? JSON.parse(JSON.stringify(editForm.value))
      : profile
  )
);

// ─── 配置导入处理 ───
const buildImportedModels = (draft: ParsedLlmProfileDraft): LlmModelInfo[] => {
  const seen = new Set<string>();
  return draft.models.flatMap((model) => {
    if (!model.id || seen.has(model.id)) return [];
    seen.add(model.id);
    const presetModel = findPresetModel(model.id, draft.providerType);
    return [
      applyMatchedModelMetadata(
        presetModel || { id: model.id, name: model.name || model.id },
        draft.providerType
      ),
    ];
  });
};

const buildImportedProfile = (
  draft: ParsedLlmProfileDraft,
  usedIds: Set<string>,
  usedNames: Set<string>
): LlmProfile => {
  if (draft.sourceProfile) {
    const source = JSON.parse(
      JSON.stringify(draft.sourceProfile)
    ) as LlmProfile;
    let id = source.id;
    let name = draft.suggestedName.trim() || source.name;
    if (usedIds.has(id)) {
      id = generateId();
      const baseName = `${name} (副本)`;
      name = baseName;
      let suffix = 2;
      while (usedNames.has(name)) name = `${baseName} ${suffix++}`;
    }
    usedIds.add(id);
    usedNames.add(name);
    return {
      ...source,
      id,
      name,
      type: draft.providerType,
      baseUrl: draft.baseUrl.trim(),
      apiKeys: [...draft.apiKeys],
      models: draft.models.map((model) => JSON.parse(JSON.stringify(model))),
    };
  }

  const profile: LlmProfile = {
    id: generateId(),
    name: draft.suggestedName.trim(),
    type: draft.providerType,
    baseUrl: draft.baseUrl.trim(),
    apiKeys: [...draft.apiKeys],
    enabled: true,
    models: buildImportedModels(draft),
    networkStrategy: "auto",
    relaxIdCerts: false,
    http1Only: false,
    ...(draft.customHeaders
      ? { customHeaders: { ...draft.customHeaders } }
      : {}),
    ...(draft.customEndpoints
      ? { customEndpoints: { ...draft.customEndpoints } }
      : {}),
    ...(draft.options ? { options: { ...draft.options } } : {}),
  };
  usedIds.add(profile.id);
  usedNames.add(profile.name);
  return profile;
};

const createProfilesFromImport = async (drafts: ParsedLlmProfileDraft[]) => {
  const usedIds = new Set(profiles.value.map((profile) => profile.id));
  const usedNames = new Set(profiles.value.map((profile) => profile.name));
  let importedProfiles = drafts.map((draft) =>
    buildImportedProfile(draft, usedIds, usedNames)
  );
  importedProfiles = importedProfiles.map((profile, index) => {
    const documents = drafts[index].sourceDocumentIds.join("|");
    const importedIds = new Map(
      drafts.flatMap((draft, position) =>
        draft.sourceProfile && draft.sourceDocumentIds.join("|") === documents
          ? [[draft.sourceProfile.id, importedProfiles[position].id] as const]
          : []
      )
    );
    return remapVirtualChannelReferences(profile, importedIds);
  });
  const invalidProfile = importedProfiles.find(
    (profile) =>
      !profile.name || (profile.type !== "virtual" && !profile.baseUrl)
  );
  if (invalidProfile) {
    customMessage.error("候选渠道缺少名称或 API 地址，无法创建");
    return;
  }

  const completed: LlmProfile[] = [];
  const failed: LlmProfile[] = [];
  for (const profile of importedProfiles) {
    try {
      await saveProfile(profile);
      completed.push(profile);
    } catch {
      failed.push(profile);
    }
  }

  if (completed[0]) selectProfile(completed[0].id);
  if (!failed.length) {
    customMessage.success(`已创建 ${completed.length} 个渠道`);
  } else if (completed.length) {
    customMessage.warning(
      `已创建 ${completed.length} 个渠道，${failed.length} 个保存失败`
    );
  } else {
    customMessage.error("渠道保存失败，请检查配置存储状态后重试");
  }
};

const applyImportedProfileDraft = (draft: ParsedLlmProfileDraft) => {
  if (draft.sourceProfile) {
    const currentId = editForm.value.id;
    const source = JSON.parse(
      JSON.stringify(draft.sourceProfile)
    ) as LlmProfile;
    editForm.value = {
      ...source,
      id: currentId,
      name: draft.suggestedName.trim() || source.name,
      type: draft.providerType,
      baseUrl: draft.baseUrl.trim(),
      apiKeys: [...draft.apiKeys],
      models: draft.models.map((model) => JSON.parse(JSON.stringify(model))),
    };
    apiKeyInput.value = editForm.value.apiKeys.join(", ");
    customMessage.success("已完整应用导入渠道配置");
    return;
  }

  editForm.value.name = draft.suggestedName;
  editForm.value.type = draft.providerType;
  editForm.value.baseUrl = draft.baseUrl;

  if (draft.apiKeys.length) {
    editForm.value.apiKeys = [...draft.apiKeys];
    apiKeyInput.value = draft.apiKeys.join(", ");
  }
  if (draft.models.length) {
    editForm.value.models = buildImportedModels(draft);
  }
  if (draft.customHeaders) {
    editForm.value.customHeaders = {
      ...(editForm.value.customHeaders || {}),
      ...draft.customHeaders,
    };
  }
  if (draft.customEndpoints) {
    editForm.value.customEndpoints = {
      ...(editForm.value.customEndpoints || {}),
      ...draft.customEndpoints,
    };
  }
  if (draft.options) {
    editForm.value.options = {
      ...(editForm.value.options || {}),
      ...draft.options,
    };
  }
  customMessage.success("已应用导入配置");
};

const applyMatchedModelMetadata = (
  model: LlmModelInfo,
  providerType: string
): LlmModelInfo =>
  materializeModel({
    ...model,
    provider: model.provider || providerType,
  }).model;
const openDeepLinkInfo = () => {
  showLlmServiceInfoDialog.value = true;
};

const openMultiKeyManager = () => {
  showMultiKeyManager.value = true;
};

// ─── API 端点预览 ───
const apiEndpointPreview = computed(() => {
  if (!editForm.value.baseUrl) return "";
  return generateLlmApiEndpointPreview(
    editForm.value.baseUrl,
    editForm.value.type,
    editForm.value
  );
});

const endpointHintText = computed(() =>
  getLlmEndpointHint(editForm.value.type)
);

// ─── 网络设置 ───
const networkCollapseActive = ref<string[]>([]);

const networkSettingSummary = computed(() => {
  const parts: string[] = [];
  const strategy = editForm.value.networkStrategy || "auto";
  const strategyMap: Record<string, string> = {
    auto: "自动",
    proxy: "后端代理",
    native: "原生请求",
  };
  parts.push(strategyMap[strategy] || strategy);

  if (strategy !== "native") {
    if (editForm.value.relaxIdCerts) parts.push("放宽证书");
    if (editForm.value.http1Only) parts.push("HTTP/1.1");
  }

  const headersCount = editForm.value.customHeaders
    ? Object.keys(editForm.value.customHeaders).length
    : 0;
  if (headersCount > 0) parts.push(`${headersCount} 个请求头`);

  const endpointsCount = editForm.value.customEndpoints
    ? Object.keys(editForm.value.customEndpoints).length
    : 0;
  if (endpointsCount > 0) parts.push(`${endpointsCount} 个自定义端点`);

  return parts.join(" · ");
});
</script>

<template>
  <div
    class="llm-settings-page"
    data-testid="llm-service-settings"
    :class="{ 'is-narrow': isNarrow }"
    ref="containerRef"
  >
    <div v-if="origin" class="setup-toolbar">
      <span>{{
        !selectedProfile
          ? "选择或添加渠道，确认服务地址和对话模型。"
          : !editForm.enabled
            ? "请启用要使用的渠道。"
            : editForm.type !== "virtual" && !apiKeyInput.trim()
              ? "请核对 API 地址。服务需要密钥时，请填写 API Key。"
              : "检查模型列表只获取目录。要验证对话，请在模型行点击测试。"
      }}</span>
      <el-button
        type="primary"
        :disabled="isSaving || !!saveError"
        @click="returnToSource"
        >{{
          origin === "guide"
            ? "返回指南"
            : !hasChatModel
              ? "返回对话"
              : origin === "agent"
                ? "继续创建智能体"
                : "返回对话并选择模型"
        }}</el-button
      >
    </div>
    <div class="settings-layout">
      <!-- 左侧：渠道列表 -->
      <ProfileSidebar
        title="渠道"
        :profiles="profiles"
        :selected-id="selectedProfileId"
        @select="selectProfile"
        @add="handleAddClick"
        @toggle="handleToggle"
        @update:profiles="updateProfilesOrder"
      >
        <template #add-button>
          <el-dropdown trigger="click" @command="handleAddCommand">
            <el-button type="primary" size="small" aria-label="添加渠道">
              <Plus :size="14" />
              添加
              <ChevronDown :size="14" />
            </el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="standard">普通渠道</el-dropdown-item>
                <el-dropdown-item command="virtual">组合渠道</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </template>
        <template #header-actions>
          <el-tooltip
            content="导入渠道文件"
            placement="bottom"
            :show-after="500"
          >
            <el-button
              link
              class="info-button"
              aria-label="导入渠道文件"
              data-testid="llm-profile-import"
              @click="handleImportClick"
            >
              <FileUp :size="16" />
            </el-button>
          </el-tooltip>
          <el-tooltip content="导出渠道" placement="bottom" :show-after="500">
            <el-button
              link
              class="info-button"
              aria-label="导出渠道"
              data-testid="llm-profile-export"
              :disabled="!profiles.length"
              @click="openExportDialog(null)"
            >
              <FileDown :size="16" />
            </el-button>
          </el-tooltip>
          <el-tooltip content="查看说明" placement="bottom" :show-after="500">
            <el-button link @click="openDeepLinkInfo" class="info-button">
              <Info :size="16" />
            </el-button>
          </el-tooltip>
        </template>
        <template #item="{ profile }">
          <DynamicIcon
            :src="getProviderIcon(profile) || ''"
            class="profile-icon"
            :alt="profile.name"
          />
          <div
            class="profile-info"
            data-testid="llm-profile-item"
            :data-profile-id="profile.id"
          >
            <div class="profile-name">{{ profile.name }}</div>
            <div class="profile-type">
              {{ getProviderTypeInfo(profile.type)?.name }}
            </div>
            <div class="profile-models">{{ profile.models.length }} 个模型</div>
          </div>
        </template>
      </ProfileSidebar>

      <!-- 右侧：配置编辑 -->
      <div class="editor-container" ref="editorContainerRef">
        <ProfileEditor
          v-if="selectedProfile"
          :title="selectedProfile.name"
          :show-save="false"
          @delete="handleDelete"
        >
          <template #extra-actions>
            <span role="status">{{
              isSaving
                ? "保存中…"
                : saveConflict
                  ? "配置已更新，草稿已保留"
                  : saveError
                    ? "保存失败，草稿已保留"
                    : isDirty
                      ? "待保存"
                      : "已保存"
            }}</span>
            <el-button
              v-if="saveError && !saveConflict"
              size="small"
              @click="saveCurrentProfile"
              >重试保存</el-button
            >
            <el-button
              v-if="saveError"
              size="small"
              @click="refreshCurrentProfile"
              >放弃草稿并刷新</el-button
            >
            <el-button
              type="primary"
              plain
              size="small"
              @click="openExportDialog(selectedProfileId)"
            >
              <template #icon>
                <FileDown :size="14" />
              </template>
              导出
            </el-button>
          </template>
          <template #header-actions>
            <DynamicIcon
              :src="getProviderIcon(editForm) || ''"
              class="profile-editor-icon"
              :alt="editForm.name"
            />
          </template>
          <el-form
            :model="editForm"
            :class="{ 'setup-form': origin && editForm.type !== 'virtual' }"
            :label-width="formLabelPosition === 'top' ? 'auto' : '120px'"
            :label-position="formLabelPosition"
          >
            <el-form-item label="渠道名称">
              <el-input
                v-model="editForm.name"
                placeholder="例如: 我的 OpenAI"
                maxlength="50"
                show-word-limit
              />
            </el-form-item>

            <el-form-item label="渠道类型">
              <el-select
                v-model="editForm.type"
                @change="editForm.channelTypeSelected = true"
                :disabled="editForm.type === 'virtual'"
                style="width: 100%"
              >
                <el-option
                  v-for="provider in providerTypes.filter(
                    (p) => p.type !== 'virtual' || editForm.type === 'virtual'
                  )"
                  :key="provider.type"
                  :label="provider.name"
                  :value="provider.type"
                />
              </el-select>
              <div class="form-hint">
                选择厂商、聚合平台或协议类型；聚合渠道可按模型配置协议。
              </div>
            </el-form-item>

            <el-form-item label="供应商图标">
              <el-input
                v-model="editForm.icon"
                placeholder="自定义图标路径或URL，或选择预设"
              >
                <template #append>
                  <el-button @click="openProviderIconSelector"
                    >选择预设</el-button
                  >
                </template>
              </el-input>
            </el-form-item>

            <VirtualChannelEditor
              v-if="editForm.type === 'virtual'"
              v-model:profile="editForm"
              :profiles="profiles"
            />
            <template v-else>
              <el-form-item class="service-address" label="API 地址">
                <el-input
                  v-model="editForm.baseUrl"
                  placeholder="https://api.openai.com"
                >
                  <template #append>
                    <el-tooltip
                      content="导入渠道配置"
                      placement="top"
                      :show-after="500"
                    >
                      <el-button @click="showConfigImportForEdit = true">
                        <Terminal :size="14" />
                      </el-button>
                    </el-tooltip>
                    <el-popconfirm
                      title="确定要重置为默认 API 地址吗？"
                      confirm-button-text="确定"
                      cancel-button-text="取消"
                      @confirm="resetBaseUrl"
                    >
                      <template #reference>
                        <el-button>重置</el-button>
                      </template>
                    </el-popconfirm>
                  </template>
                </el-input>

                <div v-if="apiEndpointPreview" class="api-preview-container">
                  <div class="api-preview-url">{{ apiEndpointPreview }}</div>
                  <div class="api-preview-hint">
                    {{ endpointHintText }}
                  </div>
                </div>
                <div v-else>
                  <div class="form-hint">
                    <span
                      >默认:
                      {{
                        getProviderTypeInfo(editForm.type)?.defaultBaseUrl
                      }}</span
                    >
                  </div>
                </div>

                <!-- 快捷链接 -->
                <div
                  v-if="editForm.links && editForm.links.length > 0"
                  class="preset-links-bar"
                >
                  <span class="links-title">快捷方式:</span>
                  <div class="links-list">
                    <el-tooltip
                      v-for="link in editForm.links"
                      :key="link.url"
                      :content="link.url"
                      placement="top"
                      :show-after="500"
                    >
                      <el-link
                        :href="link.url"
                        target="_blank"
                        type="primary"
                        underline="never"
                        class="link-item"
                      >
                        <ExternalLink :size="12" class="link-icon" />
                        {{ link.label }}
                      </el-link>
                    </el-tooltip>
                  </div>
                </div>
              </el-form-item>

              <el-form-item label="工具调用通道">
                <el-select v-model="toolHandlingPreset" style="width: 100%">
                  <el-option label="自动检测" value="auto" />
                  <el-option label="直连，AIO 消费工具调用" value="aio-local" />
                  <el-option
                    label="透明代理，AIO 消费原生调用"
                    value="transparent-native"
                  />
                  <el-option label="VCP 文本协议后端消费" value="vcp-text" />
                  <el-option
                    label="上游消费原生工具调用"
                    value="upstream-native"
                  />
                </el-select>
                <div class="form-hint">
                  当前处理方式：{{
                    resolvedToolHandling.handling.callConsumer === "aio"
                      ? "AIO 执行工具"
                      : "上游执行工具"
                  }}。 {{ resolvedToolHandling.evidence.join("；") }}。
                </div>
              </el-form-item>

              <el-form-item
                v-if="toolHandlingPreset === 'vcp-text'"
                label="AIO 工具分布式注册"
              >
                <el-select v-model="distributedExposure" style="width: 100%">
                  <el-option label="尚未确认" value="unknown" />
                  <el-option
                    label="已确认所用工具与方法全部注册"
                    value="complete"
                  />
                  <el-option label="仅部分注册" value="partial" />
                  <el-option label="未注册" value="none" />
                </el-select>
                <div class="form-hint">
                  请在 VCP 分布式节点确认智能体要用的工具与方法。只使用 VCP
                  自有工具时，关闭智能体的 AIO 工具调用。
                </div>
              </el-form-item>

              <!-- 动态渠道特有配置。聚合渠道的默认协议为低频回退项，初始折叠以优先展示模型配置。 -->
              <SettingListRenderer
                v-if="currentConfigFields.length > 0"
                class="channel-provider-settings"
                :items="currentConfigFields"
                :settings="editForm.options || {}"
                @update:settings="(val) => (editForm.options = val)"
              />

              <!-- 网络设置折叠区域 -->
              <el-collapse
                v-model="networkCollapseActive"
                class="network-collapse"
              >
                <el-collapse-item name="network">
                  <template #title>
                    <div class="network-collapse-title">
                      <span class="network-collapse-label">网络设置</span>
                      <span class="network-collapse-summary">{{
                        networkSettingSummary
                      }}</span>
                    </div>
                  </template>

                  <el-form-item label="网络方案">
                    <el-radio-group v-model="editForm.networkStrategy">
                      <el-radio-button value="auto">自动选择</el-radio-button>
                      <el-radio-button value="proxy">后端代理</el-radio-button>
                      <el-radio-button value="native">原生请求</el-radio-button>
                    </el-radio-group>
                    <div class="form-hint">
                      <span v-if="editForm.networkStrategy === 'auto'">
                        默认使用后端 Rust 代理。支持底层网络微调，可绕过
                        CORS，并自动处理本地文件协议。
                      </span>
                      <span v-else-if="editForm.networkStrategy === 'proxy'">
                        强制通过后端 Rust 代理。支持放宽证书校验、强制 HTTP/1.1
                        等底层配置，可绕过 CORS。
                      </span>
                      <span v-else-if="editForm.networkStrategy === 'native'">
                        强制使用前端原生请求。但不支持底层网络微调，且受限于浏览器安全策略。
                      </span>
                    </div>
                  </el-form-item>

                  <el-form-item
                    label="代理行为"
                    v-if="editForm.networkStrategy !== 'native'"
                  >
                    <div style="display: flex; gap: 20px">
                      <el-checkbox
                        v-model="editForm.relaxIdCerts"
                        label="放宽证书校验"
                      />
                      <el-checkbox
                        v-model="editForm.http1Only"
                        label="强制 HTTP/1.1"
                      />
                    </div>
                    <div class="form-hint">
                      放宽证书校验允许自签名证书；强制 HTTP/1.1
                      用于兼容特定服务，默认由客户端与服务器协商 HTTP 版本。
                    </div>
                  </el-form-item>

                  <el-form-item label="自定义请求头">
                    <el-button
                      type="primary"
                      plain
                      size="small"
                      style="margin-right: 8px"
                      @click="showCustomHeadersDialog = true"
                    >
                      编辑请求头
                      <span
                        v-if="
                          editForm.customHeaders &&
                          Object.keys(editForm.customHeaders).length > 0
                        "
                      >
                        ({{ Object.keys(editForm.customHeaders).length }})
                      </span>
                    </el-button>
                    <div class="form-hint">
                      为该渠道的所有请求附加自定义 HTTP 请求头。
                    </div>
                  </el-form-item>

                  <el-form-item label="高级端点">
                    <el-button
                      type="primary"
                      plain
                      size="small"
                      style="margin-right: 8px"
                      @click="showCustomEndpointsDialog = true"
                    >
                      编辑端点
                      <span
                        v-if="
                          editForm.customEndpoints &&
                          Object.keys(editForm.customEndpoints).length > 0
                        "
                      >
                        ({{ Object.keys(editForm.customEndpoints).length }})
                      </span>
                    </el-button>
                    <div class="form-hint">
                      自定义特定操作（如聊天、嵌入）的 API 端点路径。
                    </div>
                  </el-form-item>
                </el-collapse-item>
              </el-collapse>

              <el-form-item class="service-key" label="API Key">
                <div style="display: flex; gap: 8px; width: 100%">
                  <el-input
                    v-model="apiKeyInput"
                    data-sensitive
                    type="password"
                    placeholder="可选,某些服务可能不需要。多个密钥用逗号分隔"
                    show-password
                    style="flex: 1"
                    @blur="updateApiKeys"
                  />
                  <el-button
                    type="primary"
                    plain
                    :loading="isTestingConnection"
                    @click="testConnection"
                  >
                    检查模型列表
                  </el-button>
                </div>
                <div v-if="modelListResult" class="probe-summary">
                  <el-tag
                    :type="modelListResult.success ? 'success' : 'danger'"
                    size="small"
                  >
                    {{
                      modelListResult.success ? "模型列表正常" : "模型列表失败"
                    }}
                  </el-tag>
                  <span>
                    {{
                      modelListResult.responsePreview ||
                      modelListResult.errorMessage
                    }}
                    · {{ Math.round(modelListResult.totalMs) }} ms
                  </span>
                </div>
                <div
                  v-if="editForm.apiKeys.length > 0"
                  class="form-hint multi-key-hint"
                >
                  <span>已配置 {{ editForm.apiKeys.length }} 个密钥</span>
                  <el-button
                    link
                    type="primary"
                    size="small"
                    @click="openMultiKeyManager"
                  >
                    管理密钥状态
                  </el-button>
                </div>
              </el-form-item>

              <el-divider />

              <el-form-item class="service-models" label="模型配置">
                <div class="model-list-container">
                  <ModelList
                    :models="editForm.models"
                    :expand-state="editForm.modelGroupsExpandState || {}"
                    :loading="isFetchingModels"
                    :test-loading="modelTestLoading"
                    :test-results="modelProbeResults"
                    :batch-testing="isBatchTesting"
                    :provider-type="editForm.type"
                    :profiles="profiles"
                    :current-profile-id="editForm.id"
                    @add="addModel"
                    @edit="editModel"
                    @test="openModelProbeDialog"
                    @batch-test="openModelProbeDialog()"
                    @batch-route="showBatchRouteDialog = true"
                    @delete="deleteModel"
                    @delete-group="deleteModelGroup"
                    @clear="clearAllModels"
                    @fetch="fetchModels"
                    @batch-apply-presets="
                      (models) => (editForm.models = models)
                    "
                    @update:expand-state="
                      (state: any) => (editForm.modelGroupsExpandState = state)
                    "
                  />
                </div>
              </el-form-item>
            </template>
          </el-form>
        </ProfileEditor>

        <!-- 空状态 -->
        <div v-else class="empty-state">
          <p>选择或添加一个模型渠道</p>
        </div>
      </div>
    </div>

    <!-- 渠道创建对话框 -->
    <CreateProfileDialog
      v-model:visible="showCreateProfileDialog"
      :existing-profiles="profiles"
      :initial-mode="createProfileInitialMode"
      :initial-category="initialCategory"
      @create-from-preset="createFromPresetTemplate"
      @create-from-blank="createNewProfile()"
      @create-from-config="createProfilesFromImport"
    />

    <LlmProfileExportDialog
      v-if="showProfileExportDialog"
      v-model:visible="showProfileExportDialog"
      :profiles="profilesForExport"
      :selected-profile-id="exportSelectedProfileId"
    />

    <!-- 编辑界面的配置导入对话框 -->
    <ConfigImportDialog
      v-model:visible="showConfigImportForEdit"
      :existing-profiles="
        profiles.filter((profile) => profile.id !== selectedProfileId)
      "
      @import="applyImportedProfileDraft"
    />

    <!-- 模型编辑对话框 -->
    <ModelEditDialog
      v-if="showModelDialog"
      v-model:visible="showModelDialog"
      :model="editingModel"
      :is-editing="isEditingModel"
      :provider-type="editForm.type"
      :profile-options="editForm.options"
      @save="handleSaveModel"
    />

    <!-- 预设图标选择对话框 -->
    <BaseDialog v-model="showPresetIconDialog" title="选择预设图标" width="80%">
      <template #content>
        <IconPresetSelector
          :icons="PRESET_ICONS"
          :get-icon-path="(path: string) => path"
          show-search
          show-categories
          @select="selectPresetIcon"
        />
      </template>
    </BaseDialog>

    <!-- 批量添加模型对话框（手动添加默认入口） -->
    <BatchAddModelDialog
      v-model:visible="showBatchAddDialog"
      :existing-models="editForm.models"
      :provider-type="editForm.type"
      @add-models="handleAddModels"
    />

    <!-- 模型获取对话框 -->
    <ModelFetcherDialog
      v-if="showModelFetcherDialog"
      v-model:visible="showModelFetcherDialog"
      :models="fetchedModels"
      :raw-response="fetchedRawResponse"
      :existing-models="editForm.models"
      :provider-type="editForm.type"
      @add-models="handleAddModels"
      @remove-models="handleRemoveModels"
    />

    <ModelProbeDialog
      v-if="showModelProbeDialog"
      v-model="showModelProbeDialog"
      :profile="editForm"
      :initial-model-id="modelProbeInitialId"
      :results="modelProbeResults"
      :loading="modelTestLoading"
      :batch-running="isBatchTesting"
      :batch-progress="batchProgress"
      @test="handleTestModel"
      @batch="handleBatchTestModels"
      @cancel="cancelBatchTest"
      @apply-results="handleApplyProbeResults"
    />

    <BatchRouteBindingDialog
      v-model="showBatchRouteDialog"
      :model-count="editForm.models.length"
      @confirm="handleBatchRouteConfirm"
    />

    <!-- 自定义请求头配置弹窗 -->
    <CustomHeadersEditor
      v-model:visible="showCustomHeadersDialog"
      v-model="editForm.customHeaders"
    />

    <!-- 高级端点配置弹窗 -->
    <CustomEndpointsEditor
      v-model:visible="showCustomEndpointsDialog"
      v-model="editForm.customEndpoints"
      :provider-type="editForm.type"
    />

    <!-- 多密钥管理弹窗 -->
    <MultiKeyManagerDialog
      v-if="selectedProfile"
      v-model="showMultiKeyManager"
      v-model:profile="editForm"
      :test-loading="keyTestLoading"
      :batch-testing="isKeyBatchTesting"
      @test-key="handleTestKey"
      @test-keys="handleBatchTestKeys"
      @cancel-test="cancelKeyBatchTest"
    />

    <!-- 说明弹窗 -->
    <LlmServiceInfoDialog v-model="showLlmServiceInfoDialog" />
  </div>
</template>

<style scoped>
.setup-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 0 12px;
  font-size: 13px;
  color: var(--text-color-light);
}
.setup-form {
  display: flex;
  flex-direction: column;
}
.setup-form .service-address {
  order: -3;
}
.setup-form .service-key {
  order: -2;
}
.setup-form .service-models {
  order: -1;
}
.llm-settings-page {
  flex-direction: column;
  flex: 1;
  display: flex;
  padding: 0;
  box-sizing: border-box;
  min-height: 0;
}

.settings-layout :deep(.profile-sidebar) {
  box-sizing: border-box;
  min-height: 0;
}

.settings-layout {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 20px;
  flex: 1;
  min-height: 0;
  box-sizing: border-box;
}

.editor-container {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.is-narrow .settings-layout {
  grid-template-columns: 1fr;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  padding: 0 12px 20px 12px;
  gap: 12px;
}

.is-narrow :deep(.profile-sidebar) {
  height: auto;
  flex: 0 0 auto;
  max-height: clamp(180px, 28dvh, 280px);
  min-height: 140px;
  border-bottom: var(--border-width) solid var(--border-color);
}

.is-narrow .editor-container {
  flex: 0 0 auto;
  overflow: visible;
}

.is-narrow :deep(.profile-editor) {
  height: auto;
  border: none;
  background: transparent;
}

.is-narrow :deep(.editor-body) {
  overflow: visible;
}

.is-narrow .empty-state {
  min-height: 200px;
}

.profile-editor-icon {
  width: 24px;
  height: 24px;
  border-radius: 4px;
  margin-right: 12px;
}

.empty-state {
  background: var(--card-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-color-secondary);
  flex: 1;
}

/* 列表项样式 */
.profile-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.profile-name {
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.profile-type {
  font-size: 12px;
  color: var(--text-color-secondary);
  margin-top: 2px;
}

.profile-models {
  font-size: 11px;
  color: var(--text-color-secondary);
  margin-top: 2px;
}

.profile-icon {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 4px;
  margin-left: -6px;
  margin-right: 8px;
}

/* 表单提示 */
.form-hint {
  flex-basis: 100%;
  font-size: 12px;
  color: var(--text-color-secondary);
  margin-top: 4px;
}

.channel-provider-settings :deep(.setting-item-renderer-form-item) {
  padding-left: 0;
}

.channel-provider-settings :deep(.el-form-item__label) {
  white-space: nowrap;
}

.channel-provider-settings :deep(.form-hint) {
  padding-left: 0;
}

/* API 端点预览容器 */
.api-preview-container {
  width: 100%;
  box-sizing: border-box;
  margin-top: 8px;
  padding: 8px 12px;
  background: var(--card-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
}

/* API 端点 URL 预览 */
.api-preview-url {
  font-size: 12px;
  color: var(--text-color);
  font-family: "Consolas", "Monaco", "Courier New", monospace;
  word-break: break-all;
  line-height: 1.5;
  margin-bottom: 6px;
}

/* API 端点提示文本 */
.api-preview-hint {
  font-size: 11px;
  color: var(--text-color-secondary);
  opacity: 0.7;
  line-height: 1.4;
}

/* 网络设置折叠面板 */
.network-collapse {
  width: 100%;
  margin: 4px 0 16px;
  box-sizing: border-box;
  --el-collapse-border-color: var(--border-color);
  --el-collapse-header-height: 40px;
  --el-collapse-header-bg-color: transparent;
  --el-collapse-header-font-size: 13px;
  --el-collapse-content-bg-color: transparent;
  --el-collapse-content-font-size: 13px;
}

.network-collapse :deep(.el-collapse-item__header) {
  padding: 0 12px;
  transition: background-color 0.3s;
}

.network-collapse :deep(.el-collapse-item__header:hover) {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.05)
  );
}

.network-collapse :deep(.el-collapse-item__content) {
  padding: 12px 0 4px;
}

.network-collapse-title {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
}

.network-collapse-label {
  font-weight: 500;
  flex-shrink: 0;
  box-sizing: border-box;
}

.network-collapse-summary {
  font-size: 12px;
  color: var(--text-color-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-sizing: border-box;
}

.model-list-container {
  width: 100%;
}

.multi-key-hint {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.probe-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  margin-top: 6px;
  color: var(--text-color-secondary);
  font-size: 12px;
}

/* 快捷链接样式 */
.preset-links-bar {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  flex-wrap: wrap;
}

.links-title {
  font-size: 12px;
  color: var(--text-color-secondary);
  opacity: 0.8;
}

.links-list {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.link-item {
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 4px;
}

.link-icon {
  opacity: 0.7;
}

.link-item:hover .link-icon {
  opacity: 1;
}

.info-button {
  padding: 4px;
  color: var(--text-color-secondary);
  transition: color 0.3s;
}

.info-button:hover {
  color: var(--el-color-primary);
}
</style>
