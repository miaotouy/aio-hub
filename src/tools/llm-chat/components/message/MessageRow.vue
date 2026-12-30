<script setup lang="ts">
import { provideMessageAvatar } from "@/appearance/avatar";
import { computed, shallowRef } from "vue";
import { projectMessageMedia } from "@/shared/chat/media-presentation";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import "./messageRowLayout.css";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../shared/chat/session";
import type { BubbleLayoutConfig } from "../../../../shared/chat/types/settings";
import type {
  MessageLayoutInfo,
  MessageSiblingInfo,
} from "../../composables/ui/useMessageLayout";
import type {
  MessagePresentationRow,
  MessagePresentationGroup,
} from "../../utils/messagePresentation";
import { getMessageStatusPresentation } from "../../../../shared/chat/message-status";
import StreamingIndicator from "./StreamingIndicator.vue";
import ChatMessage from "./ChatMessage.vue";
import CompressionMessage from "./CompressionMessage.vue";
import ToolCallMessage from "./ToolCallMessage.vue";
import { toolActivityHeading } from "../../utils/toolActivityHeading";
import ToolResultMedia from "./ToolResultMedia.vue";
import MessageExternalAvatar from "./MessageExternalAvatar.vue";
import MessageHeader from "./MessageHeader.vue";
import MessageGroupFooter from "./MessageGroupFooter.vue";
import MessageStatistics from "./MessageStatistics.vue";
import MessageBackdrop from "./MessageBackdrop.vue";
import {
  getGroupToolbar,
  getPresentationCharacterCount,
} from "../../composables/ui/useMessagePresentation";
import type { MessageEditHandler } from "../../utils/messageEditAttempt";

type RowEditHandler = MessageEditHandler<string | ChatMessageNode["content"]>;

const props = defineProps<{
  sessionIndex: ChatSessionIndex | null;
  sessionDetail: ChatSessionDetail | null;
  message: ChatMessageNode;
  preparation?: string;
  messageDepth: number;
  segmentSelected?: boolean;
  screenshotMode?: boolean;
  readonly?: boolean;
  llmThinkRules?: import("@/shared/rich-text/types").LlmThinkRule[];
  richTextStyleOptions?: import("@/shared/rich-text/types").RichTextRendererStyleOptions;
  bubbleLayout: BubbleLayoutConfig;
  layout: MessageLayoutInfo;
  siblingInfo: MessageSiblingInfo;
  compressed: boolean;
  showAvatar: boolean;
  hideHeaderAvatar: boolean;
  outsideHeader: boolean;
  presentation: MessagePresentationRow;
  group: MessagePresentationGroup;
  characterCounts: Map<string, number>;
  actions?: Record<string, (...args: any[]) => unknown> & {
    edit?: RowEditHandler;
    "save-to-branch"?: RowEditHandler;
  };
  embedded?: boolean;
  processTitle?: string;
  pairedToolResult?: ChatMessageNode;
}>();
const activityHeading = computed(() => {
  const parent = props.sessionDetail?.nodes[props.message.parentId ?? ""];
  const heading = toolActivityHeading(parent);
  return heading && !props.processTitle?.includes(heading) ? heading : undefined;
});
// Keep the reasoning disclosure and timing, but avoid echoing a title-only summary.
const headingOnly = computed(() =>
  !!props.pairedToolResult &&
  props.message.content.length === 1 &&
  !props.message.content[0].text.trim().includes("\n") &&
  !!toolActivityHeading(props.message)
);
const inlineResultImages = computed(() =>
  props.message.role === "assistant"
    ? projectMessageMedia(props.message).images
    : []
);
const emit = defineEmits<{
  "select-segment": [id: string];
  "layout-change": [];
}>();
const content = shallowRef<{
  openContextMenu(point: { x: number; y: number }): boolean;
} | null>(null);
const grouped = computed(
  () => props.bubbleLayout.continuous && props.presentation.grouped
);
// 紧凑分组可能只占一行（折叠过程），首尾装饰此时都落在同一行。
const groupPosition = computed(() => {
  const { first, last } = props.presentation;
  if (!grouped.value || (first && last)) return "single";
  return first ? "first" : last ? "last" : "middle";
});
const interactive = computed(
  () => grouped.value && !props.readonly && !props.screenshotMode
);
const selectable = computed(
  () => interactive.value && (props.embedded || !props.presentation.last)
);
const selected = computed(() => selectable.value && props.segmentSelected);
const hideSegmentDetails = computed(
  () =>
    interactive.value &&
    !props.presentation.last &&
    !props.segmentSelected &&
    props.message.status !== "error" &&
    !props.message.metadata?.error &&
    !props.message.metadata?.emptyResponseDiagnostic &&
    !props.message.metadata?.toolReplyRecovery
);
provideMessageAvatar(() => props.group);
const headerMessage = computed(() =>
  grouped.value && props.presentation.first ? props.group.actor : props.message
);
// The activity can be on a tool far below the header when restoring a session.
const eagerAvatar = computed(
  () => !!props.group.loopActive && headerMessage.value.role === "assistant"
);
const compactFrame = computed(
  () =>
    props.bubbleLayout.continuous && !props.message.metadata?.isCompressionNode
);
const compactActions = computed(
  () => grouped.value && props.message.id !== props.group.members.at(-1)?.id
);
const toolbarTarget = computed(() =>
  compactFrame.value && !compactActions.value
    ? getGroupToolbar(props.group).value
    : null
);
const sharedHeader = computed(() => grouped.value && !props.presentation.first);
const compactHeader = computed(
  () =>
    props.bubbleLayout.continuous &&
    props.presentation.first &&
    !props.outsideHeader &&
    headerMessage.value.role !== "tool" &&
    !props.message.metadata?.isCompressionNode
);
const hideHeader = computed(
  () => props.outsideHeader || sharedHeader.value || compactHeader.value
);
const interactiveContent =
  "a,button,input,textarea,select,summary,audio,video,iframe,[contenteditable=true],[role=button],.edit-mode,.is-editing,.attachment-card";
const segmentTrigger =
  '[data-testid="message-toolbar-more"],.tool-summary,.llm-think-header';

function selectSegment(event: MouseEvent) {
  if (!selectable.value || !(event.target instanceof Element)) return;
  if (!props.embedded && event.target.closest(".process-step")) return;
  if (
    event.target.closest(segmentTrigger) ||
    (!event.target.closest(interactiveContent + ",.tool-header") &&
      window.getSelection()?.isCollapsed !== false)
  ) {
    emit("select-segment", props.message.id);
  }
}
function openSegmentMenu(event: MouseEvent | KeyboardEvent) {
  if (
    !interactive.value ||
    event.defaultPrevented ||
    !(event.target instanceof Element)
  )
    return;
  if (!props.embedded && event.target.closest(".process-step")) return;
  if (
    event instanceof KeyboardEvent &&
    !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
  )
    return;
  const trigger = event.target.closest(segmentTrigger);
  if (
    (!trigger && event.target.closest(interactiveContent)) ||
    window.getSelection()?.isCollapsed === false
  )
    return;
  const rect = (
    trigger ?? (event.currentTarget as Element)
  ).getBoundingClientRect();
  const point =
    event instanceof MouseEvent && (event.clientX || event.clientY)
      ? { x: event.clientX, y: event.clientY }
      : { x: rect.left, y: Math.min(rect.bottom, window.innerHeight) };
  if (content.value?.openContextMenu(point)) {
    event.preventDefault();
    event.stopPropagation();
    if (selectable.value) emit("select-segment", props.message.id);
  }
}
const groupStatusMessage = computed(() => {
  if (!grouped.value || !props.presentation.first) return undefined;
  if (props.group.activityNode) return props.group.activityNode;
  if (
    hideSegmentDetails.value ||
    (interactive.value &&
      (props.message.metadata?.error ||
        props.message.metadata?.emptyResponseDiagnostic))
  )
    return null;
  return undefined;
});
const { settings } = useChatSettings();
const localStatus = computed(() => {
  if (
    !sharedHeader.value ||
    props.screenshotMode ||
    !settings.value.uiPreferences.showMessageStatus
  )
    return null;
  const status = getMessageStatusPresentation(props.message);
  if (status?.status !== "error" && status?.status !== "abnormal") return null;
  if (
    interactive.value &&
    (hideSegmentDetails.value ||
      (props.message.role !== "tool" && status.detail))
  ) {
    return null;
  }
  return status;
});
const forwardedActions = computed(() => {
  const actions = props.actions ?? {};
  const compression = new Set([
    "toggle-enabled",
    "delete",
    "update-role",
  ]);
  return Object.fromEntries(
    Object.entries(actions).filter(([name]) =>
      props.message.metadata?.isCompressionNode
        ? compression.has(name)
        : ![
            "update-role",
            "edit",
            "save-to-branch",
            ...(props.message.role === "tool" ? ["reparse-tools"] : []),
          ].includes(name)
    )
  );
});
const common = computed(() => ({
  sessionIndex: props.sessionIndex,
  sessionDetail: props.sessionDetail,
  message: props.message,
  messageDepth: props.messageDepth,
  screenshotMode: props.screenshotMode,
  readonly: props.readonly,
  continuous: props.bubbleLayout.continuous,
  llmThinkRules: props.llmThinkRules,
  richTextStyleOptions: props.richTextStyleOptions,
}));
</script>
<template>
  <div
    class="chat-message-row"
    :class="{
      'message-slot': !embedded,
      'process-step': embedded,
      'heading-only': headingOnly,
      'is-continuous': bubbleLayout.continuous,
      'grouped-segment': grouped,
      'interactive-segment': selectable,
      'selected-segment': selected,
      'group-start': !embedded && presentation.first,
      'group-end': !embedded && presentation.last,
    }"
    :data-message-id="message.id"
    :data-group-id="group.id"
    :data-role="layout.role"
    :data-actor-role="grouped ? group.actor.role : layout.role"
    :data-group-position="groupPosition"
    :data-avatar-inline="!embedded && !hideHeaderAvatar && !outsideHeader"
    :data-align="layout.align"
    :data-layout-mode="bubbleLayout.mode"
    :data-avatar-placement="bubbleLayout.avatarPlacement"
    :data-header-outside="outsideHeader ? 'true' : 'false'"
  >
    <MessageExternalAvatar
      v-if="
        !embedded &&
        bubbleLayout.mode === 'bubble' &&
        !sharedHeader &&
        showAvatar &&
        bubbleLayout.avatarPlacement === 'outside' &&
        layout.align !== 'center'
      "
      :message="headerMessage"
      :eager-avatar="eagerAvatar"
      :size="bubbleLayout.avatarSize"
    />
    <div
      :ref="compactFrame && !grouped ? getGroupToolbar(group) : undefined"
      class="message-body chat-message-body"
      :class="{ 'has-external-header': outsideHeader }"
    >
      <MessageHeader
        v-if="!embedded && outsideHeader && !sharedHeader"
        class="external-header"
        :message="headerMessage"
        :eager-avatar="eagerAvatar"
        :status-message="groupStatusMessage"
        :preparation="preparation"
        :hide-avatar="hideHeaderAvatar"
        :inline-status="true"
        :screenshot-mode="screenshotMode"
        :readonly="readonly"
      />
      <div
        class="segment-surface"
        :class="
          compactFrame && !embedded
            ? 'compact-frame chat-message-surface chat-message-layout'
            : undefined
        "
      >
        <div
          v-if="grouped && !embedded"
          class="segment-backdrop segment-tint message-background-container chat-message-background"
          aria-hidden="true"
        />
        <MessageBackdrop
          v-else-if="bubbleLayout.continuous && !embedded"
          class="segment-backdrop chat-message-background"
        />
        <MessageHeader
          v-if="compactHeader && !embedded"
          class="compact-header"
          :message="headerMessage"
          :eager-avatar="eagerAvatar"
          :status-message="groupStatusMessage"
          :preparation="preparation"
          :hide-avatar="hideHeaderAvatar"
          :inline-status="bubbleLayout.mode === 'bubble'"
          :screenshot-mode="screenshotMode"
          :readonly="readonly"
        />
        <div
          class="segment-content chat-message-segment"
          :tabindex="interactive ? 0 : undefined"
          @keydown.enter.self="selectable && emit('select-segment', message.id)"
          @keydown.space.self.prevent="
            selectable && emit('select-segment', message.id)
          "
          @click="selectSegment"
          @contextmenu="openSegmentMenu"
          @keydown="openSegmentMenu"
        >
          <div
            v-if="localStatus"
            class="segment-status"
            :title="localStatus.detail"
            role="status"
          >
            {{ localStatus.label }}
          </div>
          <slot
            v-if="$slots.default"
            :paired-tool-result="pairedToolResult"
          />
          <CompressionMessage
            v-else-if="message.metadata?.isCompressionNode"
            v-bind="common"
            :on-edit="(content, operation) => actions?.edit?.(content, undefined, undefined, undefined, operation)"
            v-on="forwardedActions"
          />
          <ToolCallMessage
            ref="content"
            v-else-if="message.role === 'tool'"
            :activity-heading="activityHeading"
            v-bind="common"
            :toolbar-target="toolbarTarget"
            :siblings="siblingInfo.siblings"
            :current-sibling-index="siblingInfo.currentIndex"
            :hide-statistics="grouped"
            :compact-actions="compactActions"
            :on-edit="(content, operation) => actions?.edit?.(content, undefined, undefined, undefined, operation)"
            :on-save-to-branch="(content, operation) => actions?.['save-to-branch']?.(content, undefined, undefined, undefined, operation)"
            v-on="forwardedActions"
          />
          <ChatMessage
            ref="content"
            v-else
            v-bind="common"
            :paired-tool-result="pairedToolResult"
            :siblings="siblingInfo.siblings"
            :current-sibling-index="siblingInfo.currentIndex"
            :is-compressed="compressed"
            :toolbar-target="toolbarTarget"
            :preparation="preparation"
            :hide-header="hideHeader"
            :hide-diagnostics="hideSegmentDetails && !embedded"
            :hide-streaming-indicator="
              bubbleLayout.continuous && group.actor.role === 'assistant'
            "
            :hide-header-avatar="hideHeaderAvatar"
            :inline-status="bubbleLayout.mode === 'bubble'"
            :hide-statistics="grouped"
            :compact-actions="compactActions"
            :on-edit="actions?.edit"
            :on-save-to-branch="actions?.['save-to-branch']"
            v-on="forwardedActions"
          />
          <ToolResultMedia
            v-if="!$slots.default && inlineResultImages.length"
            :media="inlineResultImages"
          />
          <MessageStatistics
            v-if="selected && !$slots.default"
            class="segment-statistics"
            :message="message"
            :char-count="
              getPresentationCharacterCount(characterCounts, message)
            "
          />
          <StreamingIndicator
            v-if="
              group.loopActive &&
              presentation.last &&
              !embedded &&
              !screenshotMode
            "
          />
        </div>
        <div
          v-if="grouped && presentation.last && !embedded"
          class="group-footer-row"
        >
          <MessageGroupFooter
            :group="group"
            :character-counts="characterCounts"
            :screenshot-mode="screenshotMode"
            @layout-change="emit('layout-change')"
          />
          <div
            v-if="interactive && bubbleLayout.mode === 'card'"
            :ref="getGroupToolbar(group)"
            class="group-toolbar"
          />
        </div>
      </div>
      <div
        v-if="
          interactive &&
          presentation.last &&
          !embedded &&
          bubbleLayout.mode === 'bubble'
        "
        :ref="getGroupToolbar(group)"
        class="group-toolbar"
      />
    </div>
  </div>
</template>
<style scoped>
.heading-only :deep(.chat-message-thinking .think-preview) {
  display: none;
}
.message-body {
  min-width: 0;
}
.segment-surface,
.segment-content {
  display: contents;
}
.segment-status {
  padding-block: 2px;
  font-size: 12px;
  color: var(--text-color-light);
}
</style>
