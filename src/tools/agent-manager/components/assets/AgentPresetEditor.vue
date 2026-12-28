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

<template>
  <div
    class="agent-preset-editor"
    :class="{ compact: props.compact, 'auto-height': isAutoHeight }"
  >
    <!-- 头部操作栏 + 预设组面板 共用容器 -->
    <div v-if="!props.compact" class="header-group">
      <PresetGroupPanel
        :preset-groups="presetGroups"
        :local-messages="localMessages"
        @update:preset-groups="handlePresetGroupsUpdate"
        @update:local-messages="localMessages = $event"
        @sync="syncToParent"
        @edit-message="handleEditMessage"
        @convert-group="conversionGroup = $event"
      />
      <div
        ref="headerRef"
        class="editor-header"
        :class="{ 'is-narrow': isNarrow }"
      >
        <div class="header-title" @click="isCollapsed = !isCollapsed">
          <el-button link size="small" class="collapse-btn">
            <el-icon :class="{ 'is-collapsed': isCollapsed }"
              ><ArrowDown
            /></el-icon>
          </el-button>
          <span class="title-text">预设消息配置</span>
          <el-tooltip
            content="预设消息将作为所有对话的上下文基础"
            placement="top"
            :show-after="300"
          >
            <el-icon><QuestionFilled /></el-icon>
          </el-tooltip>
          <div v-if="props.modelId && totalTokens > 0" class="token-info">
            <el-tag size="small" type="info" effect="plain">
              <template v-if="isCalculatingTokens">计算中...</template>
              <template v-else>总计: {{ totalTokens }} tokens</template>
            </el-tag>
          </div>
        </div>
        <div class="header-actions">
          <el-button
            v-if="!inAgentSettings && conversionUndo"
            size="small"
            type="warning"
            plain
            @click="undoConversion"
          >
            <el-icon><RefreshLeft /></el-icon>撤销转换
          </el-button>
          <el-dropdown trigger="click" @command="handleExport">
            <div>
              <el-tooltip
                content="将当前预设导出为文件"
                placement="top"
                :show-after="300"
              >
                <el-button size="small">
                  <el-icon><Download /></el-icon>
                  导出
                  <el-icon class="el-icon--right"><ArrowDown /></el-icon>
                </el-button>
              </el-tooltip>
            </div>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="json">JSON 格式</el-dropdown-item>
                <el-dropdown-item command="yaml">YAML 格式</el-dropdown-item>
                <el-dropdown-item divided command="current-json"
                  >当前选择为普通消息（JSON）</el-dropdown-item
                >
                <el-dropdown-item command="current-yaml"
                  >当前选择为普通消息（YAML）</el-dropdown-item
                >
              </el-dropdown-menu>
            </template>
          </el-dropdown>

          <el-dropdown trigger="click" @command="handleCopy">
            <div>
              <el-tooltip
                content="将当前预设复制到剪贴板"
                placement="top"
                :show-after="300"
              >
                <el-button size="small">
                  <el-icon><CopyDocument /></el-icon>
                  复制
                  <el-icon class="el-icon--right"><ArrowDown /></el-icon>
                </el-button>
              </el-tooltip>
            </div>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="json">复制为 JSON</el-dropdown-item>
                <el-dropdown-item command="yaml">复制为 YAML</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>

          <el-dropdown trigger="click" @command="handlePasteCommand">
            <el-button size="small" aria-label="粘贴预设消息">
              <el-icon><DocumentCopy /></el-icon>粘贴
              <el-icon class="el-icon--right"><ArrowDown /></el-icon>
            </el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="message">
                  粘贴为新消息
                </el-dropdown-item>
                <el-dropdown-item divided command="preset">
                  粘贴并覆盖整个预设
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-tooltip
            content="从文件导入预设"
            placement="top"
            :show-after="300"
          >
            <el-button size="small" @click="handleImport">
              <el-icon><Upload /></el-icon>导入
            </el-button>
          </el-tooltip>
          <el-tooltip
            content="批量管理消息（移动/删除/启用）"
            placement="top"
            :show-after="300"
          >
            <el-button size="small" @click="handleOpenBatchManager">
              <el-icon><Operation /></el-icon>批量管理
            </el-button> </el-tooltip
          ><el-tooltip
            content="添加一条由多个片段拼接的组合消息"
            placement="top"
            :show-after="300"
          >
            <el-button size="small" @click="handleAddComposition">
              <el-icon><Plus /></el-icon>组合消息
            </el-button>
          </el-tooltip>
          <el-dropdown trigger="click" @command="handleAddSource">
            <el-button size="small">
              <el-icon><Plus /></el-icon>来源锚点
              <el-icon class="el-icon--right"><ArrowDown /></el-icon>
            </el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  v-for="source in sourceAnchors"
                  :key="source.id"
                  :command="source.id"
                  :disabled="
                    localMessages.some((message) => message.type === source.id)
                  "
                  >{{ source.name }}</el-dropdown-item
                >
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-tooltip
            content="添加一条新的预设消息"
            placement="top"
            :show-after="300"
          >
            <el-button type="primary" size="small" @click="handleAddMessage()">
              <el-icon><Plus /></el-icon>添加消息
            </el-button>
          </el-tooltip>
        </div>
      </div>
    </div>
    <Transition name="collapse">
      <div
        v-if="!isCollapsed || props.compact"
        class="messages-container"
        :class="{ 'auto-height': isAutoHeight }"
        :style="{ height: containerHeight }"
      >
        <div class="messages-scroll-wrapper">
          <div
            v-if="props.compact && presetGroups.length > 0"
            class="compact-group-switches"
          >
            <div class="compact-group-switches-header">
              <span>消息组</span>
              <el-tag size="small" type="info" effect="plain">
                {{ presetGroups.length }}
              </el-tag>
            </div>

            <div class="compact-group-switch-list">
              <div
                v-for="group in presetGroups"
                :key="group.id"
                class="compact-group-switch-row"
                :class="{ 'is-disabled': group.enabled === false }"
              >
                <div class="compact-group-main">
                  <span class="compact-group-name" :title="group.name">
                    {{ group.name }}
                  </span>
                  <div class="compact-group-meta">
                    <el-tag
                      size="small"
                      :type="
                        group.selectionMode === 'radio' ? 'warning' : 'info'
                      "
                      effect="plain"
                    >
                      {{ group.selectionMode === "radio" ? "单选" : "多选" }}
                    </el-tag>
                    <span class="compact-group-count">
                      {{ getPresetGroupStats(group.id).enabled }}/{{
                        getPresetGroupStats(group.id).total
                      }}
                    </span>
                  </div>
                </div>
                <el-switch
                  v-model="group.enabled"
                  size="small"
                  @change="handlePresetGroupToggle(group)"
                />
              </div>
            </div>
          </div>

          <VueDraggableNext
            v-model="currentPageMessages"
            item-key="id"
            handle=".drag-handle"
            @start="onDragStart"
            @end="onDragEnd"
            class="messages-list"
            ghost-class="ghost-message"
            drag-class="drag-message"
            :force-fallback="true"
            :fallback-on-body="true"
            :fallback-tolerance="3"
            :animation="200"
          >
            <div
              v-for="element in currentPageMessages"
              :key="element.id"
              v-memo="[
                element,
                element.isEnabled,
                element.content,
                element.presetComposition,
                element.role,
                element.name,
                element.injectionStrategy,
                element.modelMatch,
                element.toolCondition,
                element.roleSwitchMatch,
                element.turnScopedSystem,
                element.presetAttachments,
                messageTokens.get(element.id),
                element.groupId,
                presetGroups,
              ]"
              class="message-card-wrapper"
            >
              <PresetCompositionCard
                v-if="element.presetComposition"
                :message="element"
                :compact="props.compact"
                :token-count="messageTokens.get(element.id)"
                :preset-groups="presetGroups"
                :model-id="props.modelId"
                :save-message="saveCompositionMessage"
                @edit="(partId) => handleEditMessage(element, partId)"
                @duplicate="handleDuplicateMessage(element)"
                @copy="handleCopyMessage(element)"
                @remove="handleDeleteMessage(element)"
                @radio="handleRadioChange(element)"
                @toggle="handleToggleEnabled"
                @paste="handlePasteMessage(element)"
                @group-command="
                  (command) => handleGroupCommand(element, command)
                "
              />
              <PresetMessageCard
                v-else
                :element="element"
                :compact="props.compact"
                :model-id="props.modelId"
                :token-count="
                  props.modelId && messageTokens.has(element.id)
                    ? messageTokens.get(element.id)
                    : undefined
                "
                :preset-groups="presetGroups"
                :on-radio-change="handleRadioChange"
                @edit="handleEditMessage"
                @copy="handleCopyMessage"
                @duplicate="handleDuplicateMessage"
                @paste="handlePasteMessage"
                @delete="handleDeleteMessage"
                @toggle-enabled="handleToggleEnabled"
                @group-command="handleGroupCommand"
              />
            </div>
          </VueDraggableNext>

          <div v-if="localMessages.length === 0" class="empty-state">
            <el-button
              v-if="props.compact"
              text
              type="primary"
              @click="handleAddMessage()"
              >添加第一条消息</el-button
            >
            <el-empty v-else description="暂无预设消息，点击上方按钮添加">
              <el-button type="primary" @click="handleAddMessage()"
                >添加第一条消息</el-button
              >
            </el-empty>
          </div>
        </div>

        <div
          v-if="localMessages.length > pageSize"
          class="pagination-container"
        >
          <el-pagination
            v-model:current-page="currentPage"
            :page-size="pageSize"
            :total="localMessages.length"
            layout="total, prev, pager, next, jumper"
            size="small"
            background
          />
        </div>
      </div>
    </Transition>

    <PresetMessageEditor
      v-model:visible="editDialogVisible"
      :is-edit-mode="isEditMode"
      :initial-form="editForm"
      :source-anchor="editingSourceAnchor"
      :agent-name="props.agentName"
      :user-profile="effectiveUserProfile"
      :agent="props.agent"
      :llm-think-rules="props.agent?.llmThinkRules"
      :rich-text-style-options="props.agent?.richTextStyleOptions"
      :preset-groups="presetGroups"
      :save-message="handleSaveMessage"
      :initial-part-id="editingPartId"
    />

    <PresetCompositionConversion
      v-if="conversionGroup"
      :group="conversionGroup"
      :messages="localMessages"
      @close="conversionGroup = null"
      @apply="applyConversion"
    />
    <input
      ref="importFileInput"
      type="file"
      accept=".json,.yaml,.yml"
      style="display: none"
      @change="handleFileSelected"
    />

    <EditUserProfileDialog
      :visible="showUserProfileDialog"
      :profile="effectiveUserProfile ?? null"
      @update:visible="showUserProfileDialog = $event"
    />

    <STPresetImportDialog
      v-model:visible="showSTImportDialog"
      :parsed-result="stImportData"
      @confirm="handleConfirmSTImport"
    />
    <PresetAttachmentReviewDialog
      v-if="attachmentReview"
      :review="attachmentReview"
      @confirm="closeAttachmentReview"
      @cancel="closeAttachmentReview()"
    />

    <AgentPresetBatchDialog
      v-model:visible="showBatchManager"
      :messages="localMessages"
      @save="handleBatchSave"
    />

    <PresetGroupEditDialog
      v-model:visible="createGroupDialogVisible"
      @save="handleGroupDialogSave"
    />
  </div>
</template>

<script setup lang="ts">
import {
  getMessageText,
  textMessageParts,
  replaceMessageText,
} from "../../../../shared/chat/content";
import { ref, computed, watch, toRaw, nextTick, inject } from "vue";
import { cloneDeep } from "lodash-es";
import {
  createPresetPart,
  clonePresetComposition,
  assertPresetComposition,
  presetMessageRevision,
  type PresetComposition,
} from "@aiohub/agent-preset-core";
import PresetCompositionCard from "./PresetCompositionCard.vue";
import PresetCompositionConversion from "./PresetCompositionConversion.vue";
import { useElementSize } from "@vueuse/core";
import { VueDraggableNext } from "vue-draggable-next";
import { readText, writeText } from "@/platform/native/clipboard";
import { useUserProfileStore } from "@/tools/llm-chat/stores/userProfileStore";
import { useAnchorRegistry } from "@/tools/llm-chat/composables/ui/useAnchorRegistry";
import {
  isPresetSourceAnchor,
  presetSourceTemplateError,
  type PresetSourceAnchor,
} from "@/shared/chat/anchors";
import type {
  ChatMessageNode,
  InjectionStrategy,
  PresetAttachmentRef,
} from "@/shared/chat/types/message";
import { presetToolConditions } from "@/shared/chat/tool-delivery";
import type { MessageRole } from "@/shared/chat/types/common";
import type { PresetMessageGroup } from "../../../../shared/agents/types";
import { convertMacros } from "@/tools/llm-chat/services/sillyTavernParser";
import {
  QuestionFilled,
  Download,
  Upload,
  CopyDocument,
  DocumentCopy,
  Plus,
  ArrowDown,
  Operation,
  RefreshLeft,
} from "@element-plus/icons-vue";
import { customMessage } from "@/utils/customMessage";
import PresetGroupPanel from "./PresetGroupPanel.vue";
import { reconcilePresetGroupSelection } from "../../utils/presetGroupSelection";
import PresetGroupEditDialog from "./PresetGroupEditDialog.vue";
import PresetMessageEditor from "../editors/PresetMessageEditor.vue";
import EditUserProfileDialog from "@/tools/user-profile-manager/components/user-profile/EditUserProfileDialog.vue";
import STPresetImportDialog from "./STPresetImportDialog.vue";
import AgentPresetBatchDialog from "./AgentPresetBatchDialog.vue";
import PresetMessageCard from "./PresetMessageCard.vue";
import { usePresetTokenCalculator } from "./usePresetTokenCalculator";
import { usePresetImportExport } from "./usePresetImportExport";
import PresetAttachmentReviewDialog from "./PresetAttachmentReviewDialog.vue";
import { isPresetAttachmentRef } from "../editors/presetAttachmentAssets";
import {
  applyPresetGroupEnabledState,
  cleanupPresetMessageGroupRefs,
  getPresetGroupMessageStats,
  resolvePresetMessageGroupId,
} from "./presetGroupState";
import {
  getAgentPresetSource,
  type AgentModuleConfig,
} from "@/shared/agents/module-contributions";
import type {
  LlmThinkRule,
  RichTextRendererStyleOptions,
} from "@/shared/rich-text/types";
interface Props {
  modelValue?: ChatMessageNode[];
  height?: string;
  compact?: boolean;
  savePresetMessages?: (messages: ChatMessageNode[]) => Promise<void>;
  savePresetMessage?: (
    message: ChatMessageNode,
    previous: ChatMessageNode
  ) => Promise<void>;
  modelId?: string;
  agentName?: string;
  agent?: {
    userProfileId?: string | null;
    llmThinkRules?: LlmThinkRule[];
    richTextStyleOptions?: RichTextRendererStyleOptions;
    [key: string]: any;
  } | null;
}

interface Emits {
  (e: "update:modelValue", value: ChatMessageNode[]): void;
  (e: "editing", value: boolean): void;
}

const props = withDefaults(defineProps<Props>(), {
  modelValue: () => [],
  height: "500px",
  compact: false,
  modelId: "",
  agentName: "",
  agent: null,
});

const emit = defineEmits<Emits>();
const inAgentSettings = inject("agent-editor-history", null) != null;
const userProfileStore = useUserProfileStore();
const anchorRegistry = useAnchorRegistry();
const sourceAnchors = anchorRegistry
  .getSystemAnchors()
  .filter((anchor) => isPresetSourceAnchor(anchor.id));
const showUserProfileDialog = ref(false);
// 预设消息组 computed（双向绑定到 agent.presetGroups）
const presetGroups = computed<PresetMessageGroup[]>({
  get: () => props.agent?.presetGroups || [],
  set: (val) => {
    if (props.agent) props.agent.presetGroups = val;
  },
});
const localPresetSources = ref<PresetSourceAnchor[]>([]);
const presetSources = computed<PresetSourceAnchor[]>({
  get: () => props.agent?.presetSources ?? localPresetSources.value,
  set: (value) => {
    if (props.agent) props.agent.presetSources = value;
    else localPresetSources.value = value;
  },
});

const localModuleConfig = ref<AgentModuleConfig>({});
const moduleConfig = computed<AgentModuleConfig>({
  get: () => props.agent?.moduleConfig ?? localModuleConfig.value,
  set(value) {
    if (props.agent) props.agent.moduleConfig = value;
    else localModuleConfig.value = value;
  },
});

function getMessageGroup(groupId?: string): PresetMessageGroup | undefined {
  if (!groupId) return undefined;
  return presetGroups.value.find((g) => g.id === groupId);
}

const headerRef = ref<HTMLElement | null>(null);
const { width: headerWidth } = useElementSize(headerRef);
const isNarrow = computed(
  () => headerWidth.value > 0 && headerWidth.value < 800
);
const isCollapsed = ref(false);
const containerHeight = computed(() => props.height);
const isAutoHeight = computed(() => props.height === "auto");

const effectiveUserProfile = computed(
  () =>
    userProfileStore.getEffectiveProfile(props.agent?.userProfileId) ??
    undefined
);

// 本地消息列表
const localMessages = ref<ChatMessageNode[]>([]);
const importFileInput = ref<HTMLInputElement | null>(null);

// 分页
const currentPage = ref(1);
const pageSize = ref(50);

const currentPageMessages = computed({
  get: () => {
    const start = (currentPage.value - 1) * pageSize.value;
    return localMessages.value.slice(start, start + pageSize.value);
  },
  set: (newVal) => {
    const start = (currentPage.value - 1) * pageSize.value;
    const newList = [...localMessages.value];
    newList.splice(start, pageSize.value, ...newVal);
    localMessages.value = newList;
  },
});

// 编辑对话框
const editDialogVisible = ref(false);
watch(editDialogVisible, (value) => emit("editing", value), { flush: "sync" });
const isEditMode = ref(false);
const editingId = ref<string | null>(null);
const editingPartId = ref<string>();
const editingOriginal = ref<ChatMessageNode>();
const editingSourceAnchor = ref<PresetSourceAnchor>();
const conversionGroup = ref<PresetMessageGroup | null>(null);
const conversionUndo = ref<{
  messages: ChatMessageNode[];
  groups: PresetMessageGroup[];
  after: string;
}>();
const editForm = ref<{
  presetComposition?: PresetComposition;
  role: MessageRole;
  content: string;
  name?: string;
  groupId?: string;
  injectionStrategy?: InjectionStrategy;
  presetAttachments?: PresetAttachmentRef[];
  modelMatch?: ChatMessageNode["modelMatch"];
  toolCondition?: ChatMessageNode["toolCondition"];
  roleSwitchMatch?: ChatMessageNode["roleSwitchMatch"];
  turnScopedSystem?: boolean;
}>({
  role: "system",
  content: "",
  name: "",
  groupId: undefined,
  injectionStrategy: undefined,
  presetAttachments: undefined,
  modelMatch: undefined,
});
const createGroupDialogVisible = ref(false);
const pendingGroupJoinId = ref<string>();

const showBatchManager = ref(false);

async function syncToParent() {
  cleanupPresetMessageGroupRefs(localMessages.value, presetGroups.value);
  reconcilePresetGroupSelection(localMessages.value, presetGroups.value);
  if (inAgentSettings)
    emit("update:modelValue", cloneDeep(localMessages.value));
  else if (props.savePresetMessages)
    await props.savePresetMessages(toRaw(localMessages.value));
  else emit("update:modelValue", toRaw(localMessages.value));
}

function createPresetMessageId(): string {
  return `preset-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

function handleAddComposition() {
  handleAddMessage();
  editForm.value.name = "组合消息";
  editForm.value.presetComposition = {
    version: 1,
    separator: "",
    parts: [createPresetPart("")],
  };
}
async function saveCompositionMessage(
  next: ChatMessageNode,
  previous: ChatMessageNode
): Promise<void> {
  const index = localMessages.value.findIndex(
    (message) => message.id === previous.id
  );
  if (
    index < 0 ||
    presetMessageRevision(localMessages.value[index]) !==
      presetMessageRevision(previous)
  )
    throw new Error("消息已在其他位置更新，草稿已保留。请重新打开后合并修改。");
  if (next.presetComposition) {
    assertPresetComposition(next.presetComposition);
    next.content = [];
  }
  if (!inAgentSettings && props.savePresetMessage) {
    await props.savePresetMessage(next, previous);
    // Let the model watcher adopt the persisted state, including concurrent choices.
    await nextTick();
    return;
  }
  const currentIndex = localMessages.value.findIndex(
    (message) => message.id === next.id
  );
  if (currentIndex >= 0) localMessages.value.splice(currentIndex, 1, next);
  reconcilePresetGroupSelection(
    localMessages.value,
    presetGroups.value,
    next.id
  );
  await syncToParent();
}
async function applyConversion(payload: {
  message: ChatMessageNode;
  memberIds: string[];
  groupId: string;
}) {
  const before = inAgentSettings
    ? undefined
    : {
        messages: cloneDeep(localMessages.value),
        groups: cloneDeep(presetGroups.value),
      };
  const memberIds = new Set(payload.memberIds);
  const first = localMessages.value.findIndex((message) =>
    memberIds.has(message.id)
  );
  const messages = localMessages.value.filter(
    (message) => !memberIds.has(message.id)
  );
  messages.splice(first, 0, payload.message);
  localMessages.value = messages;
  presetGroups.value = presetGroups.value.filter(
    (group) => group.id !== payload.groupId
  );
  await syncToParent();
  if (before) {
    conversionUndo.value = {
      ...before,
      after: JSON.stringify([
        localMessages.value.map(presetMessageRevision),
        presetGroups.value,
      ]),
    };
  }
  conversionGroup.value = null;
  handleEditMessage(
    localMessages.value.find((message) => message.id === payload.message.id) ??
      payload.message
  );
}
async function undoConversion() {
  const undo = conversionUndo.value;
  if (!undo) return;
  if (
    JSON.stringify([
      localMessages.value.map(presetMessageRevision),
      presetGroups.value,
    ]) !== undo.after
  ) {
    customMessage.warning("转换后已有其他修改，请先保存当前内容");
    return;
  }
  localMessages.value = undo.messages;
  presetGroups.value = undo.groups;
  conversionUndo.value = undefined;
  await syncToParent();
}

// Token 计算
const { messageTokens, isCalculatingTokens, totalTokens } =
  usePresetTokenCalculator({
    localMessages,
    modelId: computed(() => props.modelId ?? ""),
    agentName: computed(() => props.agentName ?? ""),
    effectiveUserProfile,
    agent: computed(() => props.agent),
    onSyncNeeded: inAgentSettings ? undefined : syncToParent,
  });

// 导入导出
const {
  attachmentReview,
  closeAttachmentReview,
  exportAttachmentReferences,
  exportAddressOwners,
  importMessageAddresses,
  reviewExportAttachments,
  reviewImportedAttachments,
  showSTImportDialog,
  stImportData,
  handleExport,
  handleCopy,
  handlePaste: pasteEntirePreset,
  notifyImportedMessages,
  handleImport,
  handleFileSelected,
  handleConfirmSTImport,
} = usePresetImportExport({
  localMessages,
  presetGroups,
  presetSources,
  moduleConfig,
  agentName: computed(() => props.agentName ?? ""),
  onSyncToParent: syncToParent,
  importFileInput,
  agentAssets: computed(() => props.agent?.assets),
  agentId: computed(() => props.agent?.id ?? props.agent?.agentId),
  agentDisplayName: computed(() => props.agent?.displayName),
  assetGroups: computed(() => props.agent?.assetGroups),
});

const placeholderTimestamp = new Date().toISOString();

watch(
  () => props.modelValue,
  (newValue) => {
    const received = newValue ?? [];
    const msgs = inAgentSettings ? cloneDeep(received) : [...received];
    let needsSync = false;

    for (const anchor of anchorRegistry
      .getSystemAnchors()
      .filter((anchor) => anchor.kind === "placeholder")) {
      if (!msgs.some((m) => m.type === anchor.id)) {
        const placeholder: ChatMessageNode = {
          id: `${anchor.id}-placeholder`,
          parentId: null,
          childrenIds: [],
          role: "system",
          content: textMessageParts(anchor.defaultTemplate || ""),
          type: anchor.id as any,
          status: "complete",
          isEnabled: true,
          timestamp: placeholderTimestamp,
        };
        if (anchor.hasTemplate) {
          msgs.unshift(placeholder);
        } else {
          msgs.push(placeholder);
        }
        needsSync = true;
      }
    }

    localMessages.value = msgs;
    currentPage.value = Math.min(
      currentPage.value,
      Math.max(1, Math.ceil(msgs.length / pageSize.value))
    );
    // 设置载入和撤销重做只刷新列表，占位锚点随下一次列表操作提交。
    if (inAgentSettings) return;
    if (cleanupPresetMessageGroupRefs(msgs, presetGroups.value)) {
      needsSync = true;
    }
    if (needsSync) emit("update:modelValue", msgs);
  },
  { immediate: true, deep: true }
);

function onDragStart() {}
function onDragEnd() {
  return syncToParent();
}

async function handleAddSource(type: string) {
  if (
    !isPresetSourceAnchor(type) ||
    localMessages.value.some((m) => m.type === type)
  )
    return;
  const source = sourceAnchors.find((anchor) => anchor.id === type);
  if (!source) return;
  if (!source.defaultTemplate) {
    handleAddMessage(type);
    return;
  }
  const message: ChatMessageNode = {
    id: createPresetMessageId(),
    parentId: null,
    childrenIds: [],
    role: getAgentPresetSource(type)?.defaultRole ?? "system",
    injectionStrategy: getAgentPresetSource(type)?.defaultInjection,
    type,
    content: textMessageParts(source.defaultTemplate),
    status: "complete",
    isEnabled: true,
    timestamp: new Date().toISOString(),
  };
  const historyIndex = localMessages.value.findIndex(
    (m) => m.type === "chat_history"
  );
  localMessages.value.splice(
    historyIndex < 0 ? localMessages.value.length : historyIndex,
    0,
    message
  );
  if (!presetSources.value.includes(type))
    presetSources.value = [...presetSources.value, type];
  await syncToParent();
}

function rememberSource(message: ChatMessageNode) {
  const type = message.type;
  if (isPresetSourceAnchor(type) && !presetSources.value.includes(type)) {
    presetSources.value = [...presetSources.value, type];
  }
}

// 消息操作
function handleAddMessage(sourceAnchor?: PresetSourceAnchor) {
  editingId.value = null;
  editingOriginal.value = undefined;
  editingPartId.value = undefined;
  editingSourceAnchor.value = sourceAnchor;
  isEditMode.value = false;
  editForm.value = {
    role: getAgentPresetSource(sourceAnchor)?.defaultRole ?? "system",
    content: getAgentPresetSource(sourceAnchor)?.defaultTemplate ?? "",
    name: "",
    groupId: undefined,
    injectionStrategy: getAgentPresetSource(sourceAnchor)?.defaultInjection,
    presetAttachments: undefined,
    modelMatch: undefined,
  };
  editDialogVisible.value = true;
}

function handleEditMessage(message: ChatMessageNode, partId?: string) {
  editingPartId.value = partId;
  editingSourceAnchor.value = isPresetSourceAnchor(message.type)
    ? message.type
    : undefined;
  editingOriginal.value = JSON.parse(JSON.stringify(toRaw(message)));
  isEditMode.value = true;
  editingId.value = message.id;
  editForm.value = {
    role: message.role,
    content: getMessageText(message),
    presetComposition: message.presetComposition
      ? JSON.parse(JSON.stringify(message.presetComposition))
      : undefined,
    name: message.name,
    groupId: resolvePresetMessageGroupId(message.groupId, presetGroups.value),
    injectionStrategy: message.injectionStrategy,
    presetAttachments: message.presetAttachments
      ? [...message.presetAttachments]
      : undefined,
    modelMatch: message.modelMatch,
    toolCondition: message.toolCondition,
    roleSwitchMatch: message.roleSwitchMatch,
    turnScopedSystem: message.turnScopedSystem,
  };
  editDialogVisible.value = true;
}

async function handleSaveMessage(form: typeof editForm.value) {
  const normalizedForm = {
    ...form,
    groupId: resolvePresetMessageGroupId(form.groupId, presetGroups.value),
  };

  if (isEditMode.value && editingId.value) {
    const msg = localMessages.value.find((m) => m.id === editingId.value);
    if (!msg || !editingOriginal.value)
      throw new Error("原消息已被删除，请保留草稿后重新打开");
    await saveCompositionMessage(
      {
        ...msg,
        ...normalizedForm,
        content: normalizedForm.presetComposition
          ? []
          : replaceMessageText(msg.content, "text", normalizedForm.content),
      },
      editingOriginal.value
    );
    editingOriginal.value = JSON.parse(
      JSON.stringify(localMessages.value.find((item) => item.id === msg.id))
    );
    return;
  }

  const newMsg = insertMessage(normalizedForm, editingSourceAnchor.value);
  editingId.value = newMsg.id;
  isEditMode.value = true;
  editingOriginal.value = cloneDeep(newMsg);
  await syncToParent();
}

function validDelivery(
  data: Pick<ChatMessageNode, "roleSwitchMatch" | "turnScopedSystem">
) {
  const rule = data.roleSwitchMatch;
  return (
    (data.turnScopedSystem == null ||
      typeof data.turnScopedSystem === "boolean") &&
    (rule == null ||
      (Array.isArray(rule.patterns) &&
        (rule.profilePatterns == null || Array.isArray(rule.profilePatterns))))
  );
}

function insertMessage(
  form: typeof editForm.value,
  source?: PresetSourceAnchor
) {
  const message: ChatMessageNode = {
    ...form,
    id: createPresetMessageId(),
    parentId: null,
    childrenIds: [],
    content: form.presetComposition ? [] : textMessageParts(form.content),
    status: "complete",
    type: source ?? "message",
    isEnabled: true,
    timestamp: new Date().toISOString(),
  };
  rememberSource(message);
  const history = localMessages.value.findIndex(
    (m) => m.type === "chat_history"
  );
  const index = history < 0 ? localMessages.value.length : history;
  localMessages.value.splice(index, 0, message);
  reconcilePresetGroupSelection(
    localMessages.value,
    presetGroups.value,
    message.id
  );
  currentPage.value = Math.floor(index / pageSize.value) + 1;
  isCollapsed.value = false;
  return message;
}

async function handlePasteCommand(command: "message" | "preset") {
  if (command === "preset") return pasteEntirePreset();
  try {
    const text = await readText();
    if (!text?.trim()) return customMessage.warning("剪贴板为空");
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return customMessage.warning("请先在消息卡片上复制消息配置");
    }
    if (Array.isArray(data) || Array.isArray(data?.messages)) {
      return customMessage.warning(
        "剪贴板里是整套预设，请先在消息卡片上复制单条消息"
      );
    }
    if (
      !["system", "user", "assistant"].includes(data?.role) ||
      typeof data.content !== "string" ||
      (!data.presetComposition && !data.content.trim()) ||
      (data.name != null && typeof data.name !== "string") ||
      (data.injectionStrategy != null &&
        typeof data.injectionStrategy !== "object") ||
      (data.modelMatch != null &&
        (!Array.isArray(data.modelMatch.patterns) ||
          (data.modelMatch.profilePatterns != null &&
            !Array.isArray(data.modelMatch.profilePatterns)))) ||
      !validDelivery(data) ||
      (data.toolCondition != null &&
        !Object.keys(presetToolConditions).includes(data.toolCondition)) ||
      (data.presetAttachments != null &&
        (!Array.isArray(data.presetAttachments) ||
          !data.presetAttachments.every(isPresetAttachmentRef)))
    ) {
      return customMessage.warning("消息配置无效，请重新复制单条消息");
    }
    data = importMessageAddresses(data);
    const [reviewed] =
      (await reviewImportedAttachments([
        {
          name: data.name,
          presetAttachments: data.presetAttachments ?? undefined,
        },
      ])) ?? [];
    if (!reviewed) return;
    const message = insertMessage({
      role: data.role,
      content: data.content,
      name: data.name,
      injectionStrategy: data.injectionStrategy,
      modelMatch: data.modelMatch,
      toolCondition: data.toolCondition ?? undefined,
      roleSwitchMatch: data.roleSwitchMatch ?? undefined,
      turnScopedSystem: data.turnScopedSystem ?? undefined,
      presetAttachments: reviewed.presetAttachments,
      presetComposition: data.presetComposition
        ? clonePresetComposition(data.presetComposition)
        : undefined,
    });
    await syncToParent();
    notifyImportedMessages([message], "已粘贴为新消息");
  } catch (error) {
    customMessage.error(error instanceof Error ? error.message : "粘贴失败");
  }
}

async function handleCopyMessage(message: ChatMessageNode) {
  try {
    const presetAttachments =
      exportAttachmentReferences(message.presetAttachments) ?? [];
    if (!(await reviewExportAttachments([{ ...message, presetAttachments }])))
      return;
    await writeText(
      JSON.stringify(
        {
          ...exportAddressOwners([message]),
          role: message.role,
          content: getMessageText(message),
          name: message.name,
          injectionStrategy: message.injectionStrategy,
          modelMatch: message.modelMatch,
          toolCondition: message.toolCondition ?? null,
          roleSwitchMatch: message.roleSwitchMatch ?? null,
          turnScopedSystem: message.turnScopedSystem ?? null,
          presetComposition: message.presetComposition,
          presetAttachments,
        },
        null,
        2
      )
    );
    customMessage.success("消息配置已复制");
  } catch {
    customMessage.error("复制失败");
  }
}

async function handleDuplicateMessage(message: ChatMessageNode) {
  if (
    message.type &&
    (isPresetSourceAnchor(message.type) ||
      anchorRegistry.getAnchorById(message.type)?.kind === "placeholder")
  ) {
    customMessage.warning("锚点消息不可复制");
    return;
  }

  const index = localMessages.value.findIndex((m) => m.id === message.id);
  if (index === -1) {
    customMessage.error("未找到要复制的消息");
    return;
  }

  const now = new Date().toISOString();
  const duplicate: ChatMessageNode = {
    ...JSON.parse(JSON.stringify(toRaw(message))),
    id: createPresetMessageId(),
    parentId: null,
    childrenIds: [],
    lastSelectedChildId: undefined,
    timestamp: now,
    updatedAt: now,
  };

  if (duplicate.presetComposition)
    duplicate.presetComposition = clonePresetComposition(
      duplicate.presetComposition
    );
  localMessages.value.splice(index + 1, 0, duplicate);
  await syncToParent();
  customMessage.success("已复制到下方");
}

async function handlePasteMessage(message: ChatMessageNode) {
  try {
    const text = await readText();
    if (!text) return customMessage.warning("剪贴板为空");

    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }

    if (message.presetComposition && !data?.presetComposition) {
      customMessage.warning("请在组合消息编辑器中粘贴到对应片段");
      return;
    }
    if (isPresetSourceAnchor(message.type)) {
      const content =
        typeof data === "object" && data !== null ? data.content : data;
      const error = presetSourceTemplateError(
        message.type,
        typeof content === "string" ? content : ""
      );
      if (error || data?.presetComposition) {
        customMessage.warning(error ?? "来源锚点使用普通正文模板");
        return;
      }
    }
    if (typeof data === "object" && data && !validDelivery(data))
      return customMessage.warning("消息投递设置无效，请重新复制单条消息");
    if (data?.presetComposition)
      assertPresetComposition(data.presetComposition);
    if (data && typeof data === "object" && typeof data.content === "string")
      data = importMessageAddresses(data);
    let reviewedAttachments: PresetAttachmentRef[] | undefined;
    if (
      data?.presetAttachments != null &&
      !isPresetSourceAnchor(message.type)
    ) {
      const [reviewed] =
        (await reviewImportedAttachments([
          {
            name: message.name,
            presetAttachments: data.presetAttachments,
          },
        ])) ?? [];
      if (!reviewed) return;
      reviewedAttachments = reviewed.presetAttachments;
      const current = localMessages.value.find(({ id }) => id === message.id);
      if (!current) throw new Error("原预设消息已删除，请重新选择");
      message = current;
    }
    if (data?.presetComposition) {
      message.presetComposition = data.presetComposition;
      message.content = [];
    }
    if (typeof data === "object" && data !== null) {
      message.role = data.role || message.role;
      message.content = message.presetComposition
        ? []
        : typeof data.content === "string"
          ? replaceMessageText(message.content, "text", data.content)
          : message.content;
      message.name = data.name || message.name;
      message.injectionStrategy =
        data.injectionStrategy || message.injectionStrategy;
      message.modelMatch = data.modelMatch || message.modelMatch;
      if ("roleSwitchMatch" in data)
        message.roleSwitchMatch = data.roleSwitchMatch ?? undefined;
      if ("turnScopedSystem" in data)
        message.turnScopedSystem = data.turnScopedSystem ?? undefined;
      if ("toolCondition" in data)
        message.toolCondition = data.toolCondition ?? undefined;
      if (reviewedAttachments !== undefined)
        message.presetAttachments = reviewedAttachments.length
          ? reviewedAttachments
          : undefined;
      notifyImportedMessages([message], "已粘贴并覆盖消息");
    } else {
      message.content = textMessageParts(convertMacros(data));
      customMessage.success("已粘贴文本内容");
    }
    await syncToParent();
  } catch {
    customMessage.error("粘贴失败");
  }
}

async function handleDeleteMessage(message: ChatMessageNode) {
  if (
    message.type &&
    anchorRegistry.getAnchorById(message.type)?.kind === "placeholder"
  ) {
    customMessage.warning("锚点消息不可删除");
    return;
  }
  const index = localMessages.value.findIndex((m) => m.id === message.id);
  if (index !== -1) {
    rememberSource(message);
    localMessages.value.splice(index, 1);
    await syncToParent();
    customMessage.success("删除成功");
  }
}

async function handleToggleEnabled() {
  await syncToParent();
}

// === 预设组联动逻辑 ===

function getPresetGroupStats(groupId: string) {
  return getPresetGroupMessageStats(groupId, localMessages.value);
}

async function handlePresetGroupToggle(group: PresetMessageGroup) {
  applyPresetGroupEnabledState(group, localMessages.value);
  await syncToParent();
}

async function handlePresetGroupsUpdate(groups: PresetMessageGroup[]) {
  presetGroups.value = groups;
  await syncToParent();
}

async function handleRadioChange(targetMsg: ChatMessageNode) {
  const group = getMessageGroup(targetMsg.groupId);
  if (!group || group.selectionMode !== "radio") return;
  localMessages.value.forEach((msg) => {
    if (msg.groupId === targetMsg.groupId) {
      msg.isEnabled = msg.id === targetMsg.id;
      if (msg.metadata) delete msg.metadata.lastEnabledState;
    }
  });
  await syncToParent();
}

async function handleGroupCommand(msg: ChatMessageNode, cmd: string) {
  if (cmd === "leave") {
    msg.groupId = undefined;
    if (msg.metadata) delete msg.metadata.lastEnabledState;
    await syncToParent();
  } else if (cmd.startsWith("move:")) {
    const targetGroupId = cmd.slice(5);
    const targetGroup = getMessageGroup(targetGroupId);
    if (!targetGroup) {
      msg.groupId = undefined;
      if (msg.metadata) delete msg.metadata.lastEnabledState;
      await syncToParent();
      return;
    }

    msg.groupId = targetGroupId;
    if (targetGroup && !targetGroup.enabled && msg.isEnabled !== false) {
      msg.isEnabled = false;
      if (!msg.metadata) msg.metadata = {} as any;
      msg.metadata!.lastEnabledState = true;
    }
    reconcilePresetGroupSelection(
      localMessages.value,
      presetGroups.value,
      msg.id
    );
    await syncToParent();
  } else if (cmd === "new") {
    pendingGroupJoinId.value = msg.id;
    createGroupDialogVisible.value = true;
  }
}

async function handleGroupDialogSave(
  groupData: Omit<PresetMessageGroup, "id"> & { id?: string }
) {
  const newGroup: PresetMessageGroup = {
    ...groupData,
    id: `group-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
  };
  presetGroups.value = [...presetGroups.value, newGroup];
  const member = localMessages.value.find(
    (message) => message.id === pendingGroupJoinId.value
  );
  if (member) member.groupId = newGroup.id;
  pendingGroupJoinId.value = undefined;
  await syncToParent();
  customMessage.success(`已创建组"${newGroup.name}"`);
}

function handleOpenBatchManager() {
  if (localMessages.value.length === 0) {
    customMessage.warning("暂无消息可管理");
    return;
  }
  showBatchManager.value = true;
}

async function handleBatchSave(newMessages: ChatMessageNode[]) {
  if (
    inAgentSettings &&
    JSON.stringify(newMessages) === JSON.stringify(localMessages.value)
  )
    return;
  localMessages.value.forEach(rememberSource);
  localMessages.value = newMessages;
  await syncToParent();
  customMessage.success("批量修改已应用");
}
</script>

<style scoped>
.agent-preset-editor {
  display: flex;
  flex-direction: column;
  height: auto;
  min-height: 0;
  width: 100%;
}

.header-group {
  border-radius: 8px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  overflow: hidden;
}

.editor-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  flex-wrap: wrap;
  gap: 12px;
}

.header-title {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  user-select: none;
  padding: 4px 8px;
  margin-left: -8px;
  border-radius: 6px;
  transition: background-color 0.2s;
  flex: 1;
  min-width: 140px;
}

.title-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 100px;
}

.header-title:hover {
  background-color: var(--el-fill-color-light);
}

.collapse-btn {
  padding: 0;
  pointer-events: none;
}
.collapse-btn .el-icon {
  transition: transform 0.3s ease;
}
.collapse-btn .el-icon.is-collapsed {
  transform: rotate(-90deg);
}

.collapse-enter-active,
.collapse-leave-active {
  transition: all 0.3s ease;
  overflow: hidden;
}
.collapse-enter-from,
.collapse-leave-to {
  opacity: 0;
  max-height: 0;
}
.collapse-enter-to,
.collapse-leave-from {
  opacity: 1;
  max-height: 2000px;
}

.token-info {
  margin-left: 8px;
  flex-shrink: 0;
}

.header-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
  flex: 2;
  min-width: 320px;
}

.editor-header.is-narrow .header-title {
  flex: 1 100%;
}
.editor-header.is-narrow .header-actions {
  flex: 1 1 100%;
  justify-content: flex-start;
}

.messages-container {
  flex: 0 0 auto;
  overflow: hidden;
  position: relative;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.messages-container.auto-height {
  height: auto !important;
  overflow: visible;
}

.messages-scroll-wrapper {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 16px;
  box-sizing: border-box;
}

.messages-container.auto-height .messages-scroll-wrapper {
  flex: 0 0 auto;
  overflow: visible;
}

.pagination-container {
  padding: 8px 16px;
  border-top: var(--border-width) solid var(--border-color);
  background-color: var(--card-bg);
  display: flex;
  justify-content: center;
}

.messages-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ghost-message {
  opacity: 0.5;
  background: rgba(var(--el-color-primary-rgb), 0.1);
}

.drag-message {
  opacity: 0.8;
  transform: rotate(2deg);
  box-shadow: 0 5px 15px rgba(0, 0, 0, 0.3);
  transition: none !important;
}

.empty-state {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 100%;
  min-height: 300px;
}

.agent-preset-editor.compact .messages-container {
  max-height: min(400px, 40vh);
}
.agent-preset-editor.compact .messages-scroll-wrapper {
  padding: 0;
}
.compact-group-switches {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 8px;
  padding-bottom: 8px;
  border-bottom: var(--border-width) solid var(--border-color);
}

.compact-group-switches-header {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-color);
}

.compact-group-switch-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.compact-group-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 34px;
  padding: 4px 6px;
}

.compact-group-switch-row.is-disabled {
  opacity: 0.65;
}

.compact-group-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.compact-group-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.compact-group-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.compact-group-count {
  font-size: 12px;
  color: var(--text-color-light);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.agent-preset-editor.compact .messages-list {
  gap: 2px;
}
.agent-preset-editor.compact .empty-state {
  min-height: 40px;
  font-size: 13px;
}

.el-button {
  margin: 0;
}
</style>
