<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, useId } from "vue";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import { useMessageLayout } from "@/tools/llm-chat/composables/ui/useMessageLayout";
import { useMessagePresentation } from "@/tools/llm-chat/composables/ui/useMessagePresentation";
import { provideMessageReadingState } from "@/tools/llm-chat/composables/ui/useMessageReadingState";
import MessageNavigator from "@/tools/llm-chat/components/message/MessageNavigator.vue";
import { useChatContentWidth } from "@/tools/llm-chat/composables/ui/useChatAreaLayout";
import MessageRow from "@/tools/llm-chat/components/message/MessageRow.vue";
import type { AssetOwner } from "./session";
import { usePreviewAgent } from "./usePreviewAgent";
import { messageStyle } from "@/tools/llm-chat/utils/messageStyle";
import { useUserProfileStore } from "@/tools/llm-chat/stores/userProfileStore";
const props = defineProps<{ agent?: AssetOwner }>();
const { settings } = useChatSettings();
const userProfiles = useUserProfileStore();
const previewAgent = usePreviewAgent(() => props.agent);
const assistantStyle = computed(() =>
  messageStyle(
    settings.value.uiPreferences.markdownStyle,
    previewAgent.value?.richTextStyleOptions
  )
);
const userStyle = computed(() =>
  messageStyle(
    settings.value.uiPreferences.markdownStyle,
    previewAgent.value?.richTextStyleOptions,
    userProfiles.getEffectiveProfile(previewAgent.value?.userProfileId)
  )
);
const contentWidthStyle = useChatContentWidth();
const scrollElement = ref<HTMLElement | null>(null);
const id = `appearance-${useId()}`;
provideMessageReadingState(ref(id));
const timestamp = new Date().toISOString();
// 演示消息走正常消息行和布局计算，但使用独立 ID、空会话和只读模式。
const messages = computed<ChatMessageNode[]>(() => [
  {
    id: id + "-user",
    role: "user",
    status: "complete",
    parentId: null,
    childrenIds: [id + "-assistant"],
    timestamp,
    content: [{ id: "question", type: "text", text: "今天山里下雪了吗？" }],
    metadata: {
      userProfileId: id,
      userProfileDisplayName: "我",
      userProfileIcon: "🧣",
    },
  },
  {
    id: id + "-assistant",
    role: "assistant",
    status: "complete",
    parentId: id + "-user",
    childrenIds: [],
    timestamp,
    content: [
      {
        id: "answer",
        type: "text",
        text: "刚停。风一吹，**松树上**又落了一场小雪。\n\n> 天快亮了，沿着脚印就能找到小屋。",
      },
    ],
    metadata: {
      agentId: id,
      agentDisplayName:
        previewAgent.value?.displayName || previewAgent.value?.name || "白昼",
      agentIcon: previewAgent.value?.icon || "❄️",
      modelName: "示例模型",
    },
  },
]);
const {
  bubbleLayout,
  bubbleLayoutVars,
  isBubbleMode,
  avatarPlacement,
  headerPlacement,
  getMessageLayout,
  getMessageSiblings,
  showAvatar,
  shouldHideHeaderAvatar,
  shouldUseOutsideHeader,
} = useMessageLayout({ settings, messages, getSiblings: () => [] });
const { presentation, characterCounts } = useMessagePresentation(
  messages,
  bubbleLayout
);
</script>
<template>
  <div
    class="message-list-container"
    :class="{
      'is-compact': bubbleLayout.continuous,
      'has-navigator': settings.uiPreferences.showMessageNavigator,
    }"
    :style="contentWidthStyle"
    inert
  >
    <div ref="scrollElement" class="message-list">
      <div
        class="messages-container chat-message-rows"
        :class="[
          `mode-${bubbleLayout.mode}`,
          {
            'continuous-flow': bubbleLayout.continuous,
            'avatar-outside':
              isBubbleMode && showAvatar && avatarPlacement === 'outside',
            'header-outside': isBubbleMode && headerPlacement === 'outside',
          },
        ]"
        :style="bubbleLayoutVars"
      >
        <MessageRow
          v-for="(slot, index) in presentation.slots"
          :key="slot.id"
          :message="slot.message"
          :rich-text-style-options="
            slot.message.role === 'user' ? userStyle : assistantStyle
          "
          :session-index="null"
          :session-detail="null"
          :message-depth="messages.length - index - 1"
          readonly
          :compressed="false"
          :layout="getMessageLayout(index)"
          :sibling-info="getMessageSiblings(slot.id)"
          :bubble-layout="bubbleLayout"
          :show-avatar="showAvatar"
          :hide-header-avatar="shouldHideHeaderAvatar"
          :outside-header="
            shouldUseOutsideHeader(slot.message, getMessageLayout(index))
          "
          :presentation="presentation.rows.get(slot.id)!"
          :group="presentation.groupById.get(slot.groupId)!"
          :character-counts="characterCounts"
        />
      </div>
    </div>
  </div>
  <MessageNavigator
    v-if="settings.uiPreferences.showMessageNavigator"
    inert
    :scroll-element="scrollElement"
    :points="presentation.navigationPoints"
    :message-count="presentation.navigationPoints.length"
    :current-index="presentation.navigationPoints.length"
    :compact="bubbleLayout.continuous"
  />
</template>
<style
  scoped
  src="../tools/llm-chat/components/message/messageListLayout.css"
></style>
