<script setup lang="ts">
import { computed } from "vue";
import type { ChatMessageNode } from "../types";
import { User, Bot } from "lucide-vue-next";
import { useLlmChatStore } from "../stores/llmChatStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useAgentStorage } from "@/tools/agent-manager/composables/useAgentStorage";
import {
  messageAssetOwnerId,
  resolveMessageAsset,
} from "@shared/shared/agents/asset-bindings";
import { useUserProfileStore } from "../stores/userProfileStore";
import { useChatSettings } from "../composables/useChatSettings";
import { useI18n } from "@/i18n";
import { mergeRegexConfigs, type RegexMacroValues } from "../utils/chatRegex";
import MessageContent from "./MessageContent.vue";
import MessageMenubar from "./MessageMenubar.vue";
import BranchSwitcher from "./BranchSwitcher.vue";

const props = withDefaults(
  defineProps<{
    message: ChatMessageNode;
    isActive?: boolean;
    /** Multiplier from the chat UI font-size preference. */
    fontSize?: number;
    /** 距离最新消息的深度，0 表示最新；用于 render 正则的 depthRange 过滤。 */
    messageDepth?: number;
  }>(),
  {
    messageDepth: 0,
  }
);

const emit = defineEmits<{
  (e: "click"): void;
  (e: "close"): void;
  (e: "copy", message: ChatMessageNode): void;
  (e: "copy-error"): void;
  (e: "edit", message: ChatMessageNode): void;
  (e: "reply", message: ChatMessageNode): void;
  (e: "regenerate", message: ChatMessageNode): void;
  (e: "continue", message: ChatMessageNode): void;
  (e: "delete", message: ChatMessageNode): void;
  (
    e: "switch-sibling",
    message: ChatMessageNode,
    direction: "prev" | "next"
  ): void;
  (e: "switch-branch", nodeId: string): void;
}>();

const chatStore = useLlmChatStore();
const agentStore = useAgentStore();
const { readAgentAsset } = useAgentStorage();
const userProfileStore = useUserProfileStore();
const { settings } = useChatSettings();
const { useScopedT, locale } = useI18n();
const t = useScopedT("tools.llm-chat.TokenUsage");

async function resolveLibraryImage(source: string): Promise<Blob | null> {
  const { metadata, role } = props.message;
  const viewer = agentStore.getAgentById(messageAssetOwnerId(metadata, role));
  if (!viewer) return null;
  const canReadAll =
    viewer.toolCallConfig?.toolSettings?.["agent-assets"]?.allLibraries ===
    true;
  const libraries = canReadAll
    ? agentStore.agents.filter((agent) => agent.id !== viewer.id)
    : (viewer.assetLibraries ?? []).flatMap(({ agentId }) => {
        const owner = agentStore.getAgentById(agentId);
        return owner ? [owner] : [];
      });
  const match = resolveMessageAsset(
    source,
    canReadAll
      ? {
          ...viewer,
          assetLibraries: libraries.map(({ id }) => ({ agentId: id })),
        }
      : viewer,
    metadata?.assetBindings,
    libraries
  );
  if (match?.asset.type !== "image") return null;
  const bytes = await readAgentAsset(match.owner.id, match.asset.path);
  return bytes?.length
    ? new Blob([new Uint8Array(bytes)], { type: match.asset.mimeType })
    : null;
}

/**
 * 该消息渲染阶段使用的正则配置（Message-Bound）。
 * 合并顺序对齐桌面：全局源在前、Agent 源在后；移动端暂无全局/档案级
 * regexConfig 载体，全局源当前恒为 undefined。
 */
const messageRegexConfig = computed(() =>
  mergeRegexConfigs(
    (settings.value as { regexConfig?: unknown } | undefined)?.regexConfig,
    agentStore.getAgentById(props.message.metadata?.agentId)?.regexConfig
  )
);

/**
 * render 正则宏值：message 绑定的 agent 名与有效用户档案名。
 * 语境有限，只提供 `{{user}}`/`{{char}}`，与 request 阶段保持同一取值语义。
 */
const regexMacroValues = computed<RegexMacroValues>(() => {
  const agent = agentStore.getAgentById(props.message.metadata?.agentId);
  const profile = userProfileStore.getEffectiveProfile(agent?.userProfileId);
  return {
    user: profile?.displayName || profile?.name || "User",
    char: agent?.displayName || agent?.name || "Assistant",
  };
});
const timestampLabel = computed(() => {
  if (!props.message.timestamp) return null;

  const timestamp = new Date(props.message.timestamp);
  if (Number.isNaN(timestamp.getTime())) return null;

  return new Intl.DateTimeFormat(locale.value, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(timestamp);
});
const tokenLabel = computed(() => {
  if (props.message.metadata?.contentTokenSource === "api") return t("实际");
  if (props.message.metadata?.contentTokenSource === "fallback")
    return t("字符估算");
  return t("o200k 预估");
});

function handleContentClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (target?.closest("button, a, input, textarea, select, video, audio")) {
    return;
  }
  event.stopPropagation();
  emit("click");
}
</script>

<template>
  <div
    :data-message-id="message.id"
    data-testid="chat-message"
    :data-message-role="message.role"
    :data-message-status="message.status"
    class="message-item"
    :class="[message.role, message.status, { 'is-active': isActive }]"
    :style="{ '--chat-message-font-scale': fontSize ?? 1 }"
  >
    <!-- 头部：头像 + 信息 -->
    <div class="message-header">
      <div class="avatar">
        <User v-if="message.role === 'user'" :size="14" />
        <Bot v-else :size="14" />
      </div>
      <div
        v-if="
          settings.uiPreferences.showModelInfo &&
          message.role === 'assistant' &&
          message.metadata?.modelDisplayName
        "
        class="model-info"
      >
        {{ message.metadata.modelDisplayName }}
      </div>
      <time
        v-if="settings.uiPreferences.showTimestamp && timestampLabel"
        class="timestamp-info"
        :datetime="message.timestamp"
        data-testid="chat-message-timestamp"
      >
        {{ timestampLabel }}
      </time>
    </div>

    <div class="message-container">
      <div class="content-body" @click="handleContentClick">
        <MessageContent
          :message="message"
          :regex-config="messageRegexConfig"
          :regex-macros="regexMacroValues"
          :message-depth="messageDepth"
          :resolve-library-image="resolveLibraryImage"
        />
      </div>

      <!-- 分支切换器 -->
      <BranchSwitcher :message="message" />

      <div
        v-if="
          settings.uiPreferences.showTokenCount &&
          message.metadata?.contentTokens !== undefined
        "
        class="token-info"
      >
        <span v-if="message.metadata.contentTokenSource !== 'api'">~</span
        >{{ message.metadata.contentTokens.toLocaleString() }} tokens ·
        {{ tokenLabel }}
      </div>

      <!-- 悬挂操作栏 -->
      <transition name="fade">
        <div v-if="isActive" class="menubar-wrapper">
          <MessageMenubar
            :session="chatStore.currentSession"
            :message="message"
            @close="emit('close')"
            @copy="emit('copy', message)"
            @copy-error="emit('copy-error')"
            @edit="emit('edit', message)"
            @reply="emit('reply', message)"
            @regenerate="emit('regenerate', message)"
            @continue="emit('continue', message)"
            @delete="emit('delete', message)"
            @switch-sibling="
              (direction) => emit('switch-sibling', message, direction)
            "
            @switch-branch="(nodeId) => emit('switch-branch', nodeId)"
          />
        </div>
      </transition>
    </div>
  </div>
</template>

<style scoped>
.message-item {
  display: flex;
  flex-direction: column;
  padding: 16px;
  max-width: 100%;
  position: relative;
  transition: background-color 0.2s;
}

.message-item.is-active {
  background-color: var(--container-bg);
}

.message-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  width: 100%;
}

.user .message-header {
  flex-direction: row-reverse;
}

.avatar {
  width: 20px;
  height: 20px;
  border-radius: var(--app-radius-sm);
  background: var(--container-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--text-color-light);
}

.user .avatar {
  background: color-mix(in srgb, var(--primary-color) 8%, var(--card-bg));
  color: var(--primary-color);
}

.message-container {
  display: flex;
  flex-direction: column;
  width: 100%;
}

.content-body {
  position: relative;
  transition: all 0.2s ease;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  font-size: calc(1rem * var(--chat-message-font-scale, 1));
  line-height: 1.6;
}

.user .content-body {
  padding: 12px 16px;
  border-radius: var(--app-radius-xl);
  background: var(--container-bg);
  color: var(--text-color);
  width: auto;
  min-width: 0;
  align-self: flex-end;
  max-width: 92%;
}

.assistant .content-body {
  padding: 0;
  background: transparent;
  border: none;
  color: var(--text-color);
  font-size: calc(1.05rem * var(--chat-message-font-scale, 1));
}

.message-item.is-active .content-body {
  box-shadow: 0 0 0 2px
    color-mix(in srgb, var(--primary-color) 30%, transparent);
}

.model-info,
.timestamp-info {
  font-size: var(--font-size-xs);
  font-weight: 500;
  color: var(--text-color-light);
  opacity: 0.9;
}

.timestamp-info {
  font-variant-numeric: tabular-nums;
}

.token-info {
  margin-top: 4px;
  color: var(--text-color-light);
  font-size: var(--font-size-xs);
}

/* 悬挂操作栏布局 */
.menubar-wrapper {
  margin-top: 4px;
  display: flex;
}

.user .menubar-wrapper {
  justify-content: flex-end;
}

/* 动画 */
.fade-enter-active,
.fade-leave-active {
  transition:
    opacity 0.2s,
    transform 0.2s;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
  transform: translateY(-5px);
}
</style>
