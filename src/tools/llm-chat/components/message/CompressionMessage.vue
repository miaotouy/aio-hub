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
import MessageBackdrop from "./MessageBackdrop.vue";
import { getMessageText } from "../../../../shared/chat/content";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import { computed, ref, watch, provide, nextTick, inject } from "vue";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import type { MessageRole } from "../../../../shared/chat/types/common";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../shared/chat/session";
import {
  ChevronRight,
  Database,
  Power,
  Edit2,
  Check,
  X,
  User,
  Bot,
  Settings,
  Trash2,
} from "lucide-vue-next";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useUserProfileStore } from "../../stores/userProfileStore";
import {
  resolveRawRules,
  filterRulesByRole,
  filterRulesByDepth,
  processRulesWithMacros,
} from "../../utils/chatRegexUtils";
import { createMacroContext } from "../../../../shared/chat/macros/context";
import type { ChatRegexRule } from "../../../../shared/chat/chat-regex";
import type {
  LlmThinkRule,
  RichTextRendererStyleOptions,
} from "@/shared/rich-text/types";
import { buildRichTextRendererSettings } from "../../utils/richTextRendererSettings";
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
import { createMessageEditAttempt } from "../../utils/messageEditAttempt";

interface Props {
  continuous?: boolean;
  sessionIndex: ChatSessionIndex | null;
  sessionDetail: ChatSessionDetail | null;
  message: ChatMessageNode;
  messageDepth?: number;
  llmThinkRules?: LlmThinkRule[];
  richTextStyleOptions?: RichTextRendererStyleOptions;
  /** 是否处于截图模式：隐藏编辑/删除按钮、禁用角色切换下拉 */
  screenshotMode?: boolean;
  /** 阻断所有消息写操作，用于会话只读透视 */
  readonly?: boolean;
  onEdit?: (content: string, operation: object) => Promise<void> | undefined;
}

interface Emits {
  (e: "toggle-enabled"): void;
  (e: "delete"): void;
  (e: "update-role", role: MessageRole): void;
  (e: "resize", el: HTMLElement | null): void;
}

const props = withDefaults(defineProps<Props>(), {
  messageDepth: 0,
});
const emit = defineEmits<Emits>();
const parentSessionReadOnly = inject(
  "isSessionReadOnly",
  computed(() => false)
);
const isSessionReadOnly = computed(
  () => props.readonly || parentSessionReadOnly.value
);

const { settings } = useChatSettings();
const rendererSettingsProps = computed(() =>
  buildRichTextRendererSettings(settings.value.uiPreferences)
);
const agentStore = useAgentStore();
const userProfileStore = useUserProfileStore();

// 提供消息 ID 给后代组件
provide("messageId", props.message.id);
// 提供设置给后代组件
provide("chatSettings", settings);

// 编辑状态
const isExpanded = ref(false);
const isEditing = ref(false);
const isSaving = ref(false);
const editedContent = ref(getMessageText(props.message));
let originalContent = "";
let editAttempt = createMessageEditAttempt();
let submitted = false;

const messageRef = ref<HTMLElement | null>(null);

// 监听编辑状态变化，通知父组件重新测量高度
watch([isEditing, isExpanded], () => {
  nextTick(() => {
    emit("resize", messageRef.value);
  });
});

const { currentAgentId } = useLlmChatUiState();

// ----- 正则规则处理逻辑 -----
function getAgentAndUserProfileIds(metadata: any): {
  agentId: string | undefined;
  userProfileId: string | undefined;
} {
  const agentId = metadata?.agentId ?? currentAgentId.value ?? undefined;
  // 确定 User Profile ID (Message-Bound 优先，Agent 绑定回退，Global 回退)
  let userProfileId = metadata?.userProfileId;
  if (!userProfileId) {
    const agent = agentId ? agentStore.getAgentById(agentId) : undefined;
    userProfileId = userProfileStore.getEffectiveProfile(
      agent?.userProfileId
    )?.id;
  }
  return { agentId, userProfileId };
}

const activeRules = computed(() => {
  const { agentId, userProfileId } = getAgentAndUserProfileIds(
    props.message.metadata
  );
  const agent = agentId ? agentStore.getAgentById(agentId) : undefined;
  const userProfile = userProfileStore.getEffectiveProfile(userProfileId);
  const globalConfig = settings.value.regexConfig;

  const rawRules = resolveRawRules(
    "render",
    globalConfig,
    agent?.regexConfig,
    userProfile?.regexConfig
  );

  const roleFiltered = filterRulesByRole(rawRules, props.message.role);
  return filterRulesByDepth(roleFiltered, props.messageDepth);
});

const processedRules = ref<ChatRegexRule[]>([]);
watch(
  [
    activeRules,
    () => props.sessionIndex,
    () => props.sessionDetail,
    () => props.message.metadata,
  ],
  async ([rules, sessionIndex, sessionDetail, metadata]) => {
    if (!rules || rules.length === 0) {
      processedRules.value = [];
      return;
    }
    const { agentId, userProfileId } = getAgentAndUserProfileIds(metadata);
    const agent = agentId ? agentStore.getAgentById(agentId) : undefined;
    const userProfile = userProfileStore.getEffectiveProfile(userProfileId);

    const macroContext = createMacroContext({
      agent,
      userProfile: userProfile ?? undefined,
      index: sessionIndex ?? undefined,
      detail: sessionDetail ?? undefined,
    });

    processedRules.value = await processRulesWithMacros(rules, macroContext);
  },
  { immediate: true }
);

// 角色列表
const roles: { label: string; value: MessageRole; icon: any }[] = [
  { label: "系统", value: "system", icon: Settings },
  { label: "用户", value: "user", icon: User },
  { label: "助手", value: "assistant", icon: Bot },
];

// 压缩节点是否启用（影响上下文构建）
const isEnabled = computed(() => props.message.isEnabled !== false);

// 统计信息
const stats = computed(() => {
  const meta = props.message.metadata || {};
  return {
    msgCount: meta.originalMessageCount || 0,
  };
});

// 格式化时间
const formattedTime = computed(() => {
  if (!props.message.timestamp) return "";
  return new Date(props.message.timestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
});

const startEdit = () => {
  if (isSessionReadOnly.value || isEditing.value) return;
  isExpanded.value = true;
  originalContent = getMessageText(props.message);
  editedContent.value = originalContent;
  editAttempt = createMessageEditAttempt();
  submitted = false;
  isEditing.value = true;
};

const cancelEdit = () => {
  if (!isSaving.value) isEditing.value = false;
};

const getElement = () => messageRef.value;

const saveEdit = async () => {
  if (isSaving.value || isSessionReadOnly.value || !props.onEdit) return;
  const content = editedContent.value;
  if (!submitted && content === originalContent) {
    isEditing.value = false;
    return;
  }
  isSaving.value = true;
  try {
    const job = props.onEdit(
      content,
      editAttempt(props.sessionDetail?.id, props.message.id, content)
    );
    if (!job) return;
    submitted = true;
    await job;
    isEditing.value = false;
  } catch {
    // The tree command reports the failure and the draft stays open.
  } finally {
    isSaving.value = false;
  }
};

const handleRoleChange = (role: MessageRole) => {
  if (!isSessionReadOnly.value && role !== props.message.role) {
    emit("update-role", role);
  }
};

watch(
  () => getMessageText(props.message),
  (newVal) => {
    if (!isEditing.value) {
      editedContent.value = newVal;
    }
  }
);

defineExpose({
  isSaving,
  startEdit,
  getElement,
});
</script>

<template>
  <div
    ref="messageRef"
    class="compression-message chat-message chat-message-surface"
    :class="{
      'is-disabled': !isEnabled,
      'is-editing': isEditing,
      'screenshot-mode': props.screenshotMode,
    }"
    :data-message-id="message.id"
    :data-message-role="message.role"
    :data-message-status="message.status"
  >
    <!-- 背景层：分块渲染以规避浏览器对大尺寸 backdrop-filter 的限制 -->
    <MessageBackdrop v-if="!continuous" class="chat-message-background" />

    <!-- 摘要展开/折叠入口 -->
    <button
      type="button"
      class="compression-bar"
      :disabled="props.screenshotMode"
      :title="isExpanded ? '折叠压缩摘要' : '展开压缩摘要'"
      :aria-label="isExpanded ? '折叠压缩摘要' : '展开压缩摘要'"
      :aria-expanded="isExpanded || props.screenshotMode"
      :aria-controls="`compression-summary-${message.id}`"
      @click="isExpanded = !isExpanded"
    >
      <div class="bar-line"></div>
      <div class="bar-icon">
        <Database :size="14" :class="{ 'text-primary': isEnabled }" />
      </div>
      <div class="bar-line"></div>
    </button>

    <div class="compression-content-wrapper">
      <!-- 头部信息 -->
      <div class="compression-header">
        <div class="header-left">
          <el-dropdown
            :persistent="false"
            trigger="click"
            :disabled="props.screenshotMode || isSessionReadOnly"
            @command="handleRoleChange"
          >
            <span class="role-badge" :class="message.role">
              <component
                :is="roles.find((r) => r.value === message.role)?.icon"
                :size="12"
              />
              {{ roles.find((r) => r.value === message.role)?.label }}
            </span>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  v-for="role in roles"
                  :key="role.value"
                  :command="role.value"
                  :disabled="message.role === role.value"
                >
                  <component
                    :is="role.icon"
                    :size="14"
                    style="margin-right: 8px"
                  />
                  {{ role.label }}
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <button
            type="button"
            class="summary-toggle"
            :aria-expanded="isExpanded || props.screenshotMode"
            :aria-controls="`compression-summary-${message.id}`"
            @click="isExpanded = !isExpanded"
          >
            <ChevronRight :size="14" :class="{ expanded: isExpanded }" />
            <span class="badge">上下文压缩</span>
            <span class="stat-item">{{ stats.msgCount }} 条消息</span>
          </button>
          <span class="time">{{ formattedTime }}</span>
        </div>
        <div class="header-right">
          <!-- 编辑模式按钮 -->
          <template v-if="isEditing">
            <button
              class="action-btn success"
              title="保存修改"
              :disabled="isSaving || isSessionReadOnly"
              @click="saveEdit"
            >
              <Check :size="14" />
            </button>
            <button
              class="action-btn danger"
              title="取消编辑"
              :disabled="isSaving"
              @click="cancelEdit"
            >
              <X :size="14" />
            </button>
          </template>

          <!-- 常规模式按钮(截图模式下仅显示状态徽标,不暴露交互) -->
          <template v-else>
            <button
              v-if="!props.screenshotMode && !isSessionReadOnly"
              class="action-btn"
              title="编辑摘要"
              @click="startEdit"
            >
              <Edit2 :size="14" />
            </button>

            <button
              v-if="!props.screenshotMode && !isSessionReadOnly"
              class="action-btn"
              :title="
                isEnabled
                  ? '停用压缩摘要，使用原始消息作为上下文'
                  : '启用压缩摘要，替代原始消息作为上下文'
              "
              aria-label="使用压缩摘要"
              :aria-pressed="isEnabled"
              @click="!isSessionReadOnly && emit('toggle-enabled')"
            >
              <Power :size="14" :class="{ 'text-primary': isEnabled }" />
            </button>

            <el-popconfirm
              v-if="!props.screenshotMode && !isSessionReadOnly"
              title="确定删除此压缩节点吗？"
              @confirm="!isSessionReadOnly && emit('delete')"
            >
              <template #reference>
                <button class="action-btn danger-hover" title="删除">
                  <Trash2 :size="14" />
                </button>
              </template>
            </el-popconfirm>
          </template>
        </div>
      </div>

      <!-- 摘要内容 -->
      <div
        v-if="isExpanded || props.screenshotMode"
        :id="`compression-summary-${message.id}`"
        class="compression-summary"
      >
        <el-input
          v-if="isEditing"
          :disabled="isSaving || isSessionReadOnly"
          v-model="editedContent"
          type="textarea"
          :autosize="{ minRows: 1, maxRows: 10 }"
          placeholder="请输入压缩摘要..."
          class="edit-input"
        />
        <template v-else>
          <RichTextRenderer
            suspend-on-deactivate
            v-bind="rendererSettingsProps"
            :content="getMessageText(message)"
            :regex-rules="processedRules"
            :llm-think-rules="llmThinkRules"
            :style-options="richTextStyleOptions"
          />
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.compression-message {
  position: relative;
  display: flex;
  gap: 12px;
  padding: var(--chat-message-padding, 8px 16px);
  margin: 8px 0;
  border-radius: var(--chat-message-radius, var(--_chat-default-radius, 8px));
  font-size: 13px;
  color: var(--text-color-secondary);
  /* 严禁在虚拟滚动的子项上使用高度相关的 transition */
}

/* 独立的边框层 */
.compression-message::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  border-radius: inherit;
  border: 1px dashed var(--chat-message-border-color, var(--border-color));
  transition: border-color 0.2s;
}

.compression-message:hover::after {
  border-color: var(--primary-color);
  border-style: solid;
}

.compression-message.is-disabled {
  opacity: 0.7;
  border-style: dotted;
  background-color: transparent;
}

.compression-message.is-editing {
  border-color: var(--primary-color);
  background-color: var(--bg-color-soft);
}

/* 左侧装饰条 */
.compression-bar {
  padding: 0;
  border: 0;
  background: transparent;
  flex-shrink: 0;
  position: relative;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 20px;
  cursor: pointer;
  color: var(--text-color-light);
}

.compression-bar:disabled {
  cursor: default;
}

.compression-bar:not(:disabled):hover {
  color: var(--primary-color);
}

.bar-line {
  flex: 1;
  width: 2px;
  background-color: currentColor;
  opacity: 0.2;
  border-radius: 1px;
}

.bar-icon {
  padding: 4px 0;
}

/* 内容区域 */
.compression-content-wrapper {
  position: relative;
  z-index: 3;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0; /* 防止文本溢出 */
}

.compression-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.header-left {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  align-items: center;
  gap: 8px;
}

.summary-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  padding: 2px 0;
  background: transparent;
  color: var(--text-color-secondary);
  cursor: pointer;
}

.summary-toggle .expanded {
  transform: rotate(90deg);
}

.role-badge {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
  cursor: pointer;
  transition: all 0.2s;
  background-color: var(--container-bg);
  color: var(--text-color-secondary);
}

.role-badge:hover {
  background-color: var(--hover-bg);
  color: var(--text-color-primary);
}

.role-badge.system {
  background-color: color-mix(
    in srgb,
    var(--el-color-warning) 12%,
    transparent
  );
  color: var(--warning-color);
}

.role-badge.user {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary) 12%,
    transparent
  );
  color: var(--primary-color);
}

.role-badge.assistant {
  background-color: color-mix(
    in srgb,
    var(--el-color-success) 12%,
    transparent
  );
  color: var(--success-color);
}

.badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 4px;
  background-color: color-mix(
    in srgb,
    var(--el-color-primary) 12%,
    transparent
  );
  color: var(--primary-color);
}

.time {
  font-size: 11px;
  color: var(--text-color-light);
}

.header-right {
  display: flex;
  gap: 4px;
}

.action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  background: transparent;
  color: var(--text-color-secondary);
  border-radius: 4px;
  cursor: pointer;
  transition: all 0.2s;
}

.action-btn:hover {
  background-color: var(--hover-bg);
  color: var(--text-color-primary);
}

.action-btn.success {
  color: var(--success-color);
}

.action-btn.success:hover {
  background-color: color-mix(
    in srgb,
    var(--el-color-success) 12%,
    transparent
  );
}

.action-btn.danger {
  color: var(--el-color-danger);
}

.action-btn.danger:hover {
  background-color: color-mix(in srgb, var(--el-color-danger) 12%, transparent);
}

.action-btn.danger-hover:hover {
  background-color: color-mix(in srgb, var(--el-color-danger) 12%, transparent);
  color: var(--el-color-danger);
}

.text-primary {
  color: var(--primary-color);
}

.compression-summary {
  font-family: var(--font-family-mono);
  line-height: 1.5;
  color: var(--text-color-primary);
  white-space: pre-wrap;
  word-break: break-word;
}

.edit-input :deep(.el-textarea__inner) {
  background-color: var(--input-bg);
  border-color: var(--border-color);
  color: var(--text-color-primary);
  font-family: var(--font-family-mono);
  font-size: 13px;
  padding: 4px 8px;
}

.edit-input :deep(.el-textarea__inner:focus) {
  border-color: var(--primary-color);
  box-shadow: 0 0 0 1px
    color-mix(in srgb, var(--el-color-primary) 30%, transparent);
}

.stat-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-color-light);
}
</style>
