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
import type { AgentEditorLocation } from "@/presentation/agent-editor";
import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";
import { DEFAULT_AGENT_IMAGE_COMPRESSION } from "@/shared/chat/image-dimensions";
import { toolDisplayPreferences } from "@/shared/chat/tool-display";

import {
  reactive,
  watch,
  ref,
  computed,
  shallowRef,
  provide,
  onBeforeUnmount,
} from "vue";
import {
  createAgentAssetDraft,
  type AgentAssetDraft,
} from "../../services/agentAssetDraft";
import {
  createAgentAvatarDraft,
  type AgentAvatarDraft,
} from "../../services/agentAvatarDraft";
import { useAgentEditorHistory } from "./useAgentEditorHistory";
import AgentHistoryControls from "./AgentHistoryControls.vue";
import { ElMessageBox } from "element-plus";
import { customMessage } from "@/utils/customMessage";
import type {
  ChatAgent,
  AgentEditData,
  GreetingMessage,
} from "../../../../shared/agents/types";
import type { LlmParameters } from "@/shared/chat/llm";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { PresetMessageGroup } from "../../../../shared/agents/types";
import BaseDialog from "@/components/common/BaseDialog.vue";
import EditorConflictBar from "@/components/common/EditorConflictBar.vue";
import { createEditorSession } from "@/composables/useEditorSession";
import { backendAgentsClient } from "@/services/backend-agents-client";
import { migrateSkillAgentConfig } from "@/shared/skills/agent-access";
import { editorCopy } from "@/utils/editorConflict";
import Avatar from "@/components/common/Avatar.vue";
import { Users } from "lucide-vue-next";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { provideAgentAssetContext } from "../../composables/useAgentAssetContext";
import { useAgentStore } from "../../stores/agentStore";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { createDefaultChatRegexConfig } from "@/shared/chat/chat-regex";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_SUB_AGENT_CONFIG,
} from "../../../../shared/agents/types";
import {
  DEFAULT_AGENT_KNOWLEDGE_ACCESS,
  normalizeAgentKnowledgeAccess,
} from "@/tools/knowledge-base/services/access";
import AgentEditor from "../agent-editor/AgentEditor.vue";
import MiniAgentList from "./MiniAgentList.vue";
import type {
  LlmThinkRule,
  RichTextRendererStyleOptions,
} from "@/shared/rich-text/types";

interface Props {
  saveAgent: (
    data: AgentEditData,
    options: { silent?: boolean; agentId: string }
  ) => void | Promise<void>;
  visible: boolean;
  mode: "create" | "edit";
  agent?: ChatAgent | null;
  initialData?: Partial<AgentEditData> | null;
  /**
   * 切换编辑对象时，是否同步切换当前聊天所选的智能体
   * @default false
   */
  syncToChat?: boolean;
  /** 初始分区与可选设置定位。 */
  initialLocation?: AgentEditorLocation;
}
interface Emits {
  (e: "update:visible", value: boolean): void;
}

const props = withDefaults(defineProps<Props>(), {
  agent: null,
  initialData: null,
  syncToChat: false,
});

const emit = defineEmits<Emits>();

const { settings } = useChatSettings();
const { enabledProfiles } = useLlmProfiles();
const agentStore = useAgentStore();

// 定义表单默认值
const defaultFormState = {
  id: "",
  repositoryRevision: null as number | null,
  name: "",
  displayName: "",
  agentVersion: "",
  description: "",
  icon: "",
  avatarHistory: [] as string[],
  profileId: "",
  modelId: "",
  modelCombo: "", // 用于 LlmModelSelector 的组合值 (profileId:modelId)
  userProfileId: null as string | null, // 绑定的用户档案 ID
  presetMessages: [] as ChatMessageNode[],
  presetGroups: [] as PresetMessageGroup[],
  presetSources: [] as NonNullable<ChatAgent["presetSources"]>,
  moduleConfig: {} as NonNullable<ChatAgent["moduleConfig"]>,
  greetings: [] as GreetingMessage[],
  defaultGreetingId: "", // 默认选中的开局消息 ID
  displayPresetCount: 0, // 显示的预设消息数量
  parameters: { maxTokens: DEFAULT_MAX_OUTPUT_TOKENS } as LlmParameters,
  streamEffect: "inherit" as NonNullable<ChatAgent["streamEffect"]>,
  toolDisplay: {},
  visualGuideline: "",
  llmThinkRules: [] as LlmThinkRule[], // LLM 思考块规则配置
  richTextStyleOptions: {} as RichTextRendererStyleOptions, // 富文本样式配置
  regexConfig: createDefaultChatRegexConfig(), // 正则管道配置
  tags: [] as string[],
  category: "",
  worldbookIds: [] as string[],
  worldbookSettings: {
    disableRecursion: false,
    defaultScanDepth: 2,
  },
  assets: [] as import("../../../../shared/agents/types").AgentAsset[],
  assetGroups: [] as import("../../../../shared/agents/types").AssetGroup[],
  assetCollection: undefined as ChatAgent["assetCollection"],
  shortId: undefined as string | undefined,
  assetLibraries: [] as NonNullable<ChatAgent["assetLibraries"]>,
  virtualTimeConfig: null as {
    virtualBaseTime: string;
    realBaseTime: string;
    timeScale: number;
  } | null,
  interactionConfig: {
    sendButtonCreateBranch: false,
    defaultMediaVolume: 100,
  },
  subAgentConfig: JSON.parse(JSON.stringify(DEFAULT_SUB_AGENT_CONFIG)),
  toolCallConfig: JSON.parse(JSON.stringify(DEFAULT_TOOL_CALL_CONFIG)),
  recallConfig: {
    enabled: false,
    bindings: [],
    groups: [],
    autoInjectIfMacroMissing: true,
    autoInjectPosition: "context_head",
  },
  recallSettings: { defaultProfile: "semantic" },
  knowledgeAccess: { ...DEFAULT_AGENT_KNOWLEDGE_ACCESS },
  extensionConfig: undefined as any,
  quickActionSetIds: [] as string[],
  variableConfig: undefined as any,
};

// 内部追踪当前正在编辑的智能体 ID (解耦全局选中)
const localAgentId = ref<string | null>(null);

// 当前正在编辑的智能体对象
const currentEditingAgent = computed(() => {
  if (props.mode === "create") return null;
  return agentStore.getAgentById(localAgentId.value || "");
});

// 编辑表单
const editForm = reactive(JSON.parse(JSON.stringify(defaultFormState)));
provideAgentAssetContext(
  () => (editForm.id ? editForm : undefined),
  () => agentStore.agents
);
// 删除授权组时同时撤销授权，之后复用组名也需要用户重新开启。
watch(
  () => editForm.assetGroups,
  (groups: ChatAgent["assetGroups"]) => {
    const config = editForm.assetCollection;
    if (config?.group && !groups?.some((group) => group.id === config.group)) {
      config.enabled = false;
      config.group = "";
    }
  },
  { deep: true }
);
let loadFormRequestId = 0;
const isReloading = ref(false);
const isSaving = ref(false);
const session =
  shallowRef<ReturnType<typeof createEditorSession<AgentEditData>>>();
const conflict = computed(() => session.value?.conflict.value);
const isSwitching = ref(false);
const failed = ref(false);
const busy = computed(
  () => isSaving.value || isReloading.value || isSwitching.value
);
const assetDraft = shallowRef<AgentAssetDraft>();
const avatarDraft = shallowRef<AgentAvatarDraft>();
provide("agent-asset-draft", assetDraft);
provide("agent-avatar-draft", avatarDraft);
const history = useAgentEditorHistory(editForm, busy, avatarDraft);
function releaseDraft() {
  history.reset(false);
  assetDraft.value?.dispose();
  avatarDraft.value?.dispose();
  assetDraft.value = undefined;
  avatarDraft.value = undefined;
}
function beginDraft(id: string) {
  if (assetDraft.value) releaseDraft();
  failed.value = false;
  assetDraft.value = createAgentAssetDraft(id);
  avatarDraft.value = createAgentAvatarDraft(id, saveData(editForm));
  history.reset();
}
onBeforeUnmount(() => {
  loadFormRequestId++;
  releaseDraft();
});

let openedGeneration = 0;
const repositoryUpdate = computed(() => {
  if (props.mode !== "edit" || !props.visible || isSaving.value) return null;
  const id = localAgentId.value;
  if (!id || editForm.repositoryRevision == null) return null;
  const pending = agentStore.repositoryUpdates?.[id];
  if (pending) return pending;
  const current = agentStore.getAgentById(id);
  if (!current) return "deleted";
  return (agentStore.repositoryGenerations?.[id] ?? 0) !== openedGeneration ||
    current.repositoryRevision !== editForm.repositoryRevision
    ? "updated"
    : null;
});
async function reloadSavedConfiguration() {
  if (isReloading.value || isSaving.value) return;
  const id = localAgentId.value,
    request = loadFormRequestId;
  if (!id) return;
  isReloading.value = true;
  try {
    await ElMessageBox.confirm(
      "重新加载会替换当前编辑草稿，是否继续？",
      "重新加载智能体",
      {
        confirmButtonText: "重新加载",
        cancelButtonText: "保留草稿",
        type: "warning",
        lockScroll: false,
      }
    );
    if (request !== loadFormRequestId) return;
    const saved = await agentStore.reloadSavedAgent(id);
    if (request !== loadFormRequestId) return;
    if (!saved) {
      customMessage.warning("智能体已删除");
      handleClose();
      return;
    }
    await loadFormData();
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      customMessage.error(
        error instanceof Error
          ? error.message
          : "重新加载失败，请保留草稿并重试"
      );
  } finally {
    isReloading.value = false;
  }
}

// 加载表单数据
const loadFormData = async () => {
  const requestId = ++loadFormRequestId;
  session.value = undefined;
  releaseDraft();

  // 0. 初始化本地 ID (仅在编辑模式且 localAgentId 为空时，从 props 同步一次)
  if (props.mode === "edit" && !localAgentId.value && props.agent) {
    localAgentId.value = props.agent.id;
  }

  const editingAgentId =
    props.mode === "edit" ? localAgentId.value || props.agent?.id : null;

  // 确定数据源：编辑模式优先按需加载完整详情，创建模式用 initialData
  let sourceData: Partial<AgentEditData> | ChatAgent = props.initialData || {};

  if (props.mode === "edit" && editingAgentId) {
    const loadedAgent = await agentStore.loadAgentDetails(editingAgentId);
    if (
      requestId !== loadFormRequestId ||
      localAgentId.value !== editingAgentId
    ) {
      return;
    }
    sourceData =
      loadedAgent ||
      agentStore.getAgentById(editingAgentId) ||
      props.agent ||
      {};
  }

  openedGeneration =
    agentStore.repositoryGenerations?.[editingAgentId || ""] ?? 0;

  Object.assign(editForm, formValues(sourceData), { id: localAgentId.value });
  if (props.mode === "create") {
    editForm.shortId = undefined;
    editForm.assetLibraries = [];
    editForm.parameters.imageCompression ??= {
      ...DEFAULT_AGENT_IMAGE_COMPRESSION,
    };
    for (const asset of editForm.assets) asset.entryId = crypto.randomUUID();
  }

  // 新建时使用默认模型
  if (props.mode === "create" && !editForm.modelId && !editForm.profileId) {
    const defaultModelId = settings.value.modelPreferences.defaultModel;
    if (defaultModelId) {
      for (const profile of enabledProfiles.value) {
        const model = profile.models.find((m) => m.id === defaultModelId);
        if (model) {
          editForm.profileId = profile.id;
          editForm.modelId = model.id;
          break;
        }
      }
    }
  }

  if (editForm.profileId && editForm.modelId) {
    editForm.modelCombo = `${editForm.profileId}:${editForm.modelId}`;
  }
  if (localAgentId.value) beginDraft(localAgentId.value);
  if (editingAgentId) session.value = openSession(editingAgentId, requestId);
};

const agentListVisible = ref(false);

function formValues(source: Partial<ChatAgent>) {
  const values = editorCopy(source) as Record<string, any>;
  const form = editorCopy(defaultFormState) as Record<string, any>;
  for (const key of Object.keys(defaultFormState))
    form[key] = values[key] ?? form[key];
  // Lazy sections must open on an already normalized baseline, including after undo.
  form.recallConfig.bindings ??= [];
  form.recallConfig.groups ??= [];
  form.toolCallConfig = {
    ...editorCopy(DEFAULT_TOOL_CALL_CONFIG),
    ...form.toolCallConfig,
  };
  migrateSkillAgentConfig(form.toolCallConfig);
  form.knowledgeAccess = normalizeAgentKnowledgeAccess(form.knowledgeAccess);
  form.toolDisplay = toolDisplayPreferences(values);
  form.modelCombo =
    form.profileId && form.modelId ? `${form.profileId}:${form.modelId}` : "";
  return form;
}
function saveData(editForm: Record<string, any>): AgentEditData {
  return {
    repositoryRevision: editForm.repositoryRevision ?? undefined,
    ...(props.mode === "create" && props.initialData?.presetOrigin
      ? { presetOrigin: props.initialData.presetOrigin }
      : {}),
    name: editForm.name,
    displayName: editForm.displayName || undefined,
    agentVersion: editForm.agentVersion,
    description: editForm.description,
    icon: editForm.icon,
    avatarHistory: editForm.avatarHistory,
    profileId: editForm.profileId,
    modelId: editForm.modelId,
    userProfileId: editForm.userProfileId,
    presetMessages: editForm.presetMessages,
    presetGroups: editForm.presetGroups,
    presetSources: editForm.presetSources,
    moduleConfig: editForm.moduleConfig,
    greetings: editForm.greetings,
    defaultGreetingId: editForm.defaultGreetingId,
    displayPresetCount: editForm.displayPresetCount,
    parameters: JSON.parse(JSON.stringify(editForm.parameters)),
    streamEffect: editForm.streamEffect,
    toolDisplay: Object.values(editForm.toolDisplay).some(
      (value) => value !== undefined
    )
      ? editorCopy(editForm.toolDisplay)
      : undefined,
    visualGuideline: editForm.visualGuideline || undefined,
    llmThinkRules: editForm.llmThinkRules,
    richTextStyleOptions: editForm.richTextStyleOptions,
    tags: editForm.tags,
    category: editForm.category,
    virtualTimeConfig: editForm.virtualTimeConfig || undefined,
    regexConfig: editForm.regexConfig,
    interactionConfig: editForm.interactionConfig,
    worldbookIds: editForm.worldbookIds,
    worldbookSettings: editForm.worldbookSettings,
    assets: editForm.assets,
    assetGroups: editForm.assetGroups,
    assetCollection: editForm.assetCollection,
    shortId: editForm.shortId,
    assetLibraries: editForm.assetLibraries,
    toolCallConfig: editForm.toolCallConfig,
    subAgentConfig: editForm.subAgentConfig,
    recallConfig: editForm.recallConfig,
    recallSettings: editForm.recallSettings,
    knowledgeAccess: editForm.knowledgeAccess,
    extensionConfig: editForm.extensionConfig,
    quickActionSetIds: editForm.quickActionSetIds,
    variableConfig: editForm.variableConfig,
  };
}
function openSession(
  id: string,
  request: number,
  initial = saveData(editForm)
) {
  const toData = (agent: ChatAgent | null) =>
    agent && saveData(formValues(agent));
  return createEditorSession<AgentEditData>({
    initial,
    draft: () => saveData(editForm),
    apply: (value) => {
      if (loadFormRequestId !== request) return;
      Object.assign(editForm, formValues({ ...value, id }));
      openedGeneration = agentStore.repositoryGenerations?.[id] ?? 0;
    },
    write: async (value) => {
      if (loadFormRequestId !== request)
        throw new Error("编辑对象已切换，请重新保存");
      const saved = await commit(value, id, request);
      return {
        ...saved,
        repositoryRevision:
          agentStore.getAgentById(id)?.repositoryRevision ??
          value.repositoryRevision,
      };
    },
    read: async () => toData(await backendAgentsClient.get(id)),
    reload: async () => toData(await agentStore.reloadSavedAgent(id)),
    preview: async () => {
      const { document, fileHash } = await backendAgentsClient.previewFile(id);
      return { document: toData(document)!, fileHash };
    },
    acceptFile: async ({ document, fileHash }) => {
      const result = await agentStore.refreshAgentFromFile(id, {
        revision: document.repositoryRevision!,
        fileHash: fileHash!,
      });
      if (!result.agent) throw new Error("配置文件已移走，请检查文件位置");
      return toData(result.agent);
    },
  });
}
watch(
  [
    repositoryUpdate,
    () => currentEditingAgent.value?.repositoryRevision,
    () => agentStore.repositoryGenerations?.[localAgentId.value || ""],
  ],
  () => {
    const current = currentEditingAgent.value;
    if (
      repositoryUpdate.value === "updated" &&
      current &&
      !agentStore.repositoryUpdates?.[current.id] &&
      conflict.value?.source !== "file" &&
      session.value
    ) {
      const document = saveData(formValues(current));
      session.value.show({ document });
      // 收藏只更新资产列表时立即显示新图，以已提交版本为基准保留其他字段的草稿。
      const changes = session.value.conflict.value?.differences ?? [];
      if (
        changes.some((row) => row.key === "assets" && !row.local) &&
        changes.every(
          (row) => !row.conflict && (row.local || row.key === "assets")
        )
      ) {
        editForm.assets = document.assets;
        history.acceptAssets(document.assets ?? []);
        editForm.repositoryRevision = document.repositoryRevision;
        openedGeneration = agentStore.repositoryGenerations?.[current.id] ?? 0;
        session.value = openSession(current.id, loadFormRequestId, document);
      }
    }
  }
);
async function reviewChange(action: "retry" | "reload") {
  if (isReloading.value || isSaving.value) return;
  isReloading.value = true;
  try {
    const refreshed = await session.value?.perform(action);
    if (refreshed && action === "reload" && localAgentId.value)
      beginDraft(localAgentId.value);
  } catch (error) {
    customMessage.error(
      error instanceof Error ? error.message : "读取最新配置失败"
    );
  } finally {
    isReloading.value = false;
  }
}

async function switchToAgent(target: ChatAgent, fromChat = false) {
  if (target.id === localAgentId.value || busy.value) return;
  if (!(await handleSave({ switching: true }))) return;
  isSwitching.value = true;
  try {
    localAgentId.value = target.id;
    if (props.syncToChat && !fromChat)
      useLlmChatUiState().currentAgentId.value = target.id;
    await loadFormData();
    agentListVisible.value = false;
  } finally {
    isSwitching.value = false;
  }
}

// 监听对话框打开
watch(
  () => props.visible,
  (newVisible) => {
    if (newVisible) {
      // 每次打开时，如果是编辑模式，尝试从 props 同步初始 ID
      if (props.mode === "edit" && props.agent) {
        localAgentId.value = props.agent.id;
      } else if (props.mode === "create") {
        localAgentId.value = `agent-${crypto.randomUUID()}`;
      }
      void loadFormData();
    } else {
      // 关闭时重置本地 ID，确保下次打开时能重新同步
      loadFormRequestId++;
      session.value = undefined;
      releaseDraft();
      localAgentId.value = null;
    }
  },
  { immediate: true }
);

watch(
  () => props.agent?.id,
  () => {
    if (props.visible && props.syncToChat && props.agent && session.value)
      void switchToAgent(props.agent, true);
  }
);

function handleClose() {
  emit("update:visible", false);
}

async function commit(value: AgentEditData, id: string, request: number) {
  const assets = assetDraft.value!,
    avatars = avatarDraft.value!;
  const saved = await assets.prepare(value);
  await avatars.prepare(saved);
  if (loadFormRequestId !== request)
    throw new Error("编辑对象已切换，请重新保存");
  await props.saveAgent(saved, {
    agentId: id,
    ...(props.mode === "edit" ? { silent: true } : {}),
  });
  await finishFiles(saved, assets, avatars);
  return saved;
}

async function finishFiles(
  saved: AgentEditData,
  assets: AgentAssetDraft,
  avatars: AgentAvatarDraft
) {
  // A cleanup error must never trigger a second write of an already accepted role.
  const results = await Promise.allSettled([
    assets.finish(saved),
    avatars.finish(saved),
  ]);
  for (const result of results)
    if (result.status === "rejected") {
      customMessage.warning(
        result.reason instanceof Error
          ? result.reason.message
          : "部分文件回收失败，请检查角色目录"
      );
    }
}

async function handleSave(
  options: { switching?: boolean; keep?: boolean } = {}
) {
  if (
    busy.value ||
    !assetDraft.value ||
    !avatarDraft.value ||
    !localAgentId.value
  )
    return false;
  const request = loadFormRequestId;
  const unchanged = props.mode === "edit" && !history.dirty();
  if (!unchanged) {
    if (repositoryUpdate.value && !conflict.value) return false;
    if (!editForm.name.trim() || !editForm.profileId || !editForm.modelId) {
      failed.value = true;
      customMessage.warning(
        !editForm.name.trim() ? "智能体名称不能为空" : "请选择模型"
      );
      return false;
    }
  }
  isSaving.value = true;
  try {
    if (unchanged) {
      // Includes the case where a failed save prepared files and the user undid the edit.
      await finishFiles(
        saveData(editForm),
        assetDraft.value,
        avatarDraft.value
      );
    } else if (session.value) {
      if (!(await session.value.perform(options.keep ? "keep" : "save")))
        return false;
    } else if (props.mode === "create") {
      await commit(saveData(editForm), localAgentId.value, request);
    } else return false;
    if (request !== loadFormRequestId) return false;
    if (!options.switching) handleClose();
    return true;
  } catch (error) {
    if (request !== loadFormRequestId) return false;
    failed.value = true;
    if (props.mode === "create")
      editForm.repositoryRevision =
        agentStore.getAgentById(localAgentId.value || "")?.repositoryRevision ??
        editForm.repositoryRevision;
    customMessage.error(
      error instanceof Error
        ? error.message
        : "保存智能体失败，请保留草稿并重试"
    );
    return false;
  } finally {
    isSaving.value = false;
  }
}
function requestClose() {
  if (busy.value) return false;
  if (props.mode === "create" && failed.value) void discardDraft();
  else if (props.mode === "create" || !assetDraft.value) handleClose();
  else void handleSave();
  // The parent closes only after acknowledgement, including the title button and Escape.
  return false;
}
async function discardDraft() {
  try {
    await ElMessageBox.confirm(
      "放弃本次角色设置中的修改和文件待办？",
      "放弃修改",
      {
        confirmButtonText: "放弃修改",
        cancelButtonText: "继续编辑",
        lockScroll: false,
      }
    );
  } catch {
    return;
  }
  if (failed.value && assetDraft.value && avatarDraft.value) {
    isSaving.value = true;
    try {
      await finishFiles(history.initial(), assetDraft.value, avatarDraft.value);
    } finally {
      isSaving.value = false;
    }
  }
  handleClose();
}
</script>

<template>
  <BaseDialog
    :modelValue="visible"
    :before-close="requestClose"
    :title="mode === 'edit' ? '编辑智能体' : '创建智能体'"
    width="90%"
    height="90vh"
  >
    <div
      v-if="repositoryUpdate && !conflict"
      class="repository-update"
      role="status"
    >
      <span>{{
        repositoryUpdate === "deleted"
          ? "智能体已删除，当前编辑草稿已保留。"
          : "智能体已有新的保存内容，当前编辑草稿已保留。"
      }}</span>
      <el-button
        :loading="isReloading"
        :disabled="isSaving"
        @click="reloadSavedConfiguration"
        data-testid="agent-editor-reload"
        >重新加载</el-button
      >
    </div>
    <AgentEditor
      v-if="assetDraft"
      :inert="busy"
      @input.capture="history.input"
      @focusout.capture="history.endInput"
      @pointerdown.capture="history.pointer"
      @keydown="history.keydown"
      :modelValue="editForm"
      :initial-location="initialLocation"
      :agent="currentEditingAgent"
      :mode="mode"
      :key="localAgentId || 'create'"
    />

    <template #footer>
      <div class="agent-footer">
        <EditorConflictBar
          v-if="conflict"
          :conflict="conflict"
          :busy="isSaving || isReloading"
          reload-test-id="agent-editor-reload"
          @reload="reviewChange('reload')"
          @retry="reviewChange('retry')"
          @keep="handleSave({ keep: true })"
        />
        <div class="dialog-footer" @keydown="history.keydown">
          <div class="footer-left">
            <template v-if="mode === 'edit'">
              <el-popover
                v-model:visible="agentListVisible"
                :persistent="false"
                placement="top-start"
                :width="300"
                trigger="click"
                popper-class="mini-agent-list-popover"
              >
                <template #reference>
                  <el-button :icon="Users" circle plain title="切换智能体" />
                </template>
                <MiniAgentList
                  :currentAgentId="localAgentId"
                  @switch="switchToAgent"
                  @create="requestClose"
                />
              </el-popover>
              <div v-if="currentEditingAgent" class="current-editing-info">
                <Avatar
                  :src="
                    avatarDraft?.preview(editForm.icon) ||
                    resolveAgentAvatarPath(editForm) ||
                    ''
                  "
                  :name="editForm.name"
                  :size="24"
                />
                <span class="current-editing-label">
                  正在编辑:
                  <b>{{ editForm.displayName || editForm.name }}</b
                  ><template v-if="editForm.shortId">
                    · {{ editForm.shortId }}</template
                  >
                </span>
              </div>
            </template>
          </div>
          <div class="footer-right">
            <AgentHistoryControls />
            <el-button
              v-if="mode === 'edit' && (failed || conflict || repositoryUpdate)"
              :disabled="busy"
              @click="discardDraft"
              >放弃修改</el-button
            >
            <el-button
              v-if="mode === 'create'"
              data-testid="agent-editor-cancel"
              :disabled="busy"
              @click="requestClose"
              >取消</el-button
            >
            <el-button
              type="primary"
              :data-testid="
                mode === 'edit' ? 'agent-editor-close' : 'agent-editor-save'
              "
              :loading="isSaving"
              :disabled="
                busy ||
                (!!conflict &&
                  (conflict.source === 'file' ||
                    !!conflict.error ||
                    conflict.differences.some((row) => row.conflict)) &&
                  history.dirty())
              "
              @click="handleSave()"
            >
              {{ mode === "edit" ? "关闭" : "立即创建" }}
            </el-button>
          </div>
        </div>
      </div>
    </template>
  </BaseDialog>
</template>

<style scoped>
.agent-footer {
  display: grid;
  gap: 10px;
  width: 100%;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.repository-update {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  color: var(--el-color-warning);
  background: color-mix(in srgb, var(--el-color-warning) 12%, transparent);
  border-bottom: 1px solid var(--border-color);
}
.dialog-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
  align-items: center;
  width: 100%;
}

.footer-left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.current-editing-info {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-left: 4px;
}

.current-editing-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.current-editing-label b {
  color: var(--el-text-color-primary);
}

.footer-right {
  display: flex;
  flex-wrap: wrap;
  margin-left: auto;
  align-items: center;
  gap: 12px;
}
</style>

<style>
.mini-agent-list-popover {
  padding: 0 !important;
}
.mini-agent-list-popover .el-popover__body {
  padding: 0;
}
</style>
