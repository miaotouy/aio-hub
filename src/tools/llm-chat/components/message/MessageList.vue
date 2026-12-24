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
import {
  ref,
  shallowRef,
  watch,
  nextTick,
  computed,
  onActivated,
  onDeactivated,
  onMounted,
  onBeforeUnmount,
  provide,
  reactive,
} from "vue";
import { useThrottleFn } from "@vueuse/core";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../shared/chat/session";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { useMessageLayout } from "../../composables/ui/useMessageLayout";
import { useMessageScrollAnchor } from "../../composables/ui/useMessageScrollAnchor";
import { useMessageHeights } from "../../composables/ui/useMessageHeights";
import { provideMessageReadingArea } from "../../composables/ui/useMessageReadingArea";
import {
  provideRendererReadingInteraction,
  rendererLayoutRevisionKey,
} from "@/tools/rich-text-renderer/composables/useRendererDisplay";

import {
  rendererHostActiveKey,
  rendererViewportKey,
} from "@/tools/rich-text-renderer/composables/useRendererViewState";

import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import ContextCompressionTask from "./ContextCompressionTask.vue";
import { useContextCompressor } from "../../composables/features/useContextCompressor";
import { useChatInputManager } from "../../composables/input/useChatInputManager";
import NativeRecordCards from "./NativeRecordCards.vue";
import { isRecordCall } from "../../utils/nativeRecords";
import MessageRow from "./MessageRow.vue";
import { provideMessageReadingState } from "../../composables/ui/useMessageReadingState";
import MessageProcess from "./MessageProcess.vue";
import MessageProcessRows from "./MessageProcessRows.vue";
import MessageGroupBackgrounds from "./MessageGroupBackgrounds.vue";
import { useMessagePresentation } from "../../composables/ui/useMessagePresentation";
import { foldMessageNavigation } from "../../utils/messagePresentation";
import type { Asset } from "@/types/asset-management";
import type { MessageProcessSlot } from "../../utils/messageProcesses";
import type {
  MessagePresentationGroup,
  MessagePresentationRow,
} from "../../utils/messagePresentation";

interface Props {
  sessionIndex: ChatSessionIndex | null;
  sessionDetail: ChatSessionDetail | null;
  messages: ChatMessageNode[];
  llmThinkRules?: import("@/shared/rich-text/types").LlmThinkRule[];
  richTextStyleOptions?: import("@/shared/rich-text/types").RichTextRendererStyleOptions;
  userRichTextStyleOptions?: import("@/shared/rich-text/types").RichTextRendererStyleOptions;
  /** 是否处于截图模式(隐藏交互元素、传递到子组件) */
  screenshotMode?: boolean;
  /** 显式绑定的会话作用域；为空时回退当前选中会话 */
  scopeSessionId?: string | null;
  /** 阻断所有会话写操作，用于伴生会话等只读透视场景 */
  readonly?: boolean;
}

const props = defineProps<Props>();

const store = useLlmChatStore();
const { manualCompress } = useContextCompressor();
const inputManager = useChatInputManager();
const compressionErrors = createModuleErrorHandler(
  "llm-chat/manual-compression"
);
const { settings } = useChatSettings();

// 会话作用域：有值时读写显式绑定到该会话，不再依赖 currentSessionId
const scopedSessionId = computed(() => props.scopeSessionId ?? null);
const viewSessionId = computed(
  () =>
    scopedSessionId.value ??
    props.sessionDetail?.id ??
    props.sessionIndex?.id ??
    store.currentSessionId ??
    ""
);
const compressionTask = computed(() =>
  store.getContextCompressionTask(viewSessionId.value)
);
const compressionTaskContainer = ref<HTMLElement | null>(null);

// 会话切换时如果消息还没加载，挂起滚动到底部的操作
const pendingInitialScroll = ref(false);
const listActive = ref(true);
provide(rendererHostActiveKey, listActive);
// Scope reading/selection to this list rather than the input or other panels.
const messagesContainer = ref<HTMLElement | null>(null);
const readingInteraction = provideRendererReadingInteraction(
  listActive,
  messagesContainer
);
onDeactivated(() => {
  listActive.value = false;
  suspendScrollAnchor();
  disconnectResizeObserver();
});
onActivated(() => {
  const resuming = !listActive.value;
  listActive.value = true;
  // Display children remount in the same flush. Restore again on async height changes.
  nextTick(() => {
    if (!listActive.value) return;
    if (resuming) resumeScrollAnchor();
    readingArea.refresh();
    setupResizeObserver();
  });
});

// 布局编排：压缩节点、兄弟信息、角色 / 对齐、CSS 变量
// —— 提取至 useMessageLayout,主列表与截图渲染器共享同一份计算
const {
  compressedNodeIds,
  getMessageLayout,
  getMessageSiblings,
  bubbleLayout,
  bubbleLayoutVars,
  isBubbleMode,
  avatarPlacement,
  headerPlacement,
  showAvatar,
  shouldHideHeaderAvatar,
  shouldUseOutsideHeader,
} = useMessageLayout({
  messages: computed(() => props.messages),
  settings,
  getSiblings: (id) => {
    const sessionId = scopedSessionId.value;
    return sessionId
      ? store.getSiblingsInSession(id, sessionId)
      : store.getSiblings(id);
  },
});

const isCompactMode = computed(() => bubbleLayout.value.continuous);
const { openDetails, snapshot } = provideMessageReadingState(viewSessionId);
// Updating streamed argument text must not re-project the entire list.
const previewIds = computed(() => new Set(store.nativeToolPreviews.keys()));
const recordPreviewIds = computed<Set<string>>((previous) => {
  const ids = new Set<string>();
  for (const [id, preview] of store.nativeToolPreviews)
    if (preview.calls.some(isRecordCall)) ids.add(id);
  return previous && previous.size === ids.size && [...ids].every(id => previous.has(id)) ? previous : ids;
});
const processChoices = reactive(new Map<string, boolean>());
watch(viewSessionId, () => processChoices.clear());
const { presentation, characterCounts, rowLayoutKeys } = useMessagePresentation(
  computed(() => props.messages),
  bubbleLayout,
  computed(() => settings.value.uiPreferences.navigatorPreviewLength),
  {
    runs: () =>
      [...store.generationSnapshots.values()].filter(
        (run) => run.sessionId === viewSessionId.value
      ),
    choices: processChoices,
    openDetails,
    nativePreviews: { has: (id) => previewIds.value.has(id) },
    recordPreviews: { has: (id) => recordPreviewIds.value.has(id) },
    enabled: () => !props.screenshotMode,
    autoCollapseTurnProcess: () =>
      settings.value.uiPreferences.autoCollapseTurnProcess,
  }
);
const sourceIndices = computed(
  () => new Map(props.messages.map((node, index) => [node.id, index]))
);
let renderedRows = presentation.value.rows;
let togglingProcess = false;
const crossedCompressionIds = shallowRef<ReadonlySet<string>>(new Set());
const navigation = computed(() =>
  foldMessageNavigation(
    presentation.value.navigationPoints,
    crossedCompressionIds.value
  )
);
const navigationPoints = computed(() => navigation.value.points);
const compressionPoints = computed(() =>
  presentation.value.navigationPoints.filter(
    (point) => point.compression?.enabled
  )
);
const navigationIndex = ref(0);
const selectedSegment = ref<string>();
function clearSegmentOnBackground(event: MouseEvent) {
  if (!(
    event.target instanceof Element &&
    event.target.closest(".interactive-segment .message-body") &&
    !event.target.closest(".message-header")
  )) {
    selectedSegment.value = undefined;
  }
}
watch([viewSessionId, isCompactMode], () => {
  selectedSegment.value = undefined;
});

// 截图模式：通过 prop 控制,默认 false
const screenshotMode = computed(() => props.screenshotMode ?? false);
const isSessionReadOnly = computed(() => props.readonly ?? false);
provide("screenshotMode", screenshotMode);
provide("isSessionReadOnly", isSessionReadOnly);

// 写操作统一经此代理进入 store；只读视图即便出现遗漏的事件，也不会改变会话数据。
const guardedStore = new Proxy(store, {
  get(target, property, receiver) {
    const value = Reflect.get(target, property, receiver);
    if (typeof value !== "function") return value;
    return (...args: unknown[]) => {
      if (isSessionReadOnly.value) return undefined;
      return value.apply(target, args);
    };
  },
  set(target, property, value, receiver) {
    if (isSessionReadOnly.value) return true;
    return Reflect.set(target, property, value, receiver);
  },
});

// 容器引用
provide(rendererViewportKey, messagesContainer);
const messagesInnerContainer = ref<HTMLElement | null>(null);
const textSelectedGroups = computed(() => {
  const ids = new Set<string>();
  const range = readingInteraction.range.value;
  const rows = messagesInnerContainer.value;
  if (!isCompactMode.value || !range || !rows) return ids;
  const node = range.commonAncestorContainer;
  const element = node instanceof Element ? node : node.parentElement;
  const row = element?.closest<HTMLElement>(".message-slot");
  if (row?.parentElement === rows && row.dataset.groupId) {
    ids.add(row.dataset.groupId);
  } else {
    for (const child of rows.children) {
      if (
        child instanceof HTMLElement &&
        child.dataset.groupId &&
        range.intersectsNode(child)
      )
        ids.add(child.dataset.groupId);
    }
  }
  return ids;
});
const readingArea = provideMessageReadingArea({
  viewport: messagesContainer,
  rows: messagesInnerContainer,
  active: listActive,
  all: () => !!props.screenshotMode,
  selection: readingInteraction.range,
  focus: readingInteraction.focus,
});
const {
  suspend: suspendScrollAnchor,
  resume: resumeScrollAnchor,
  cancelResume,
  rememberReadingAnchor,
  preserveReadingPosition,
  navigateToMessage,
  navigationTargetId,
  shouldStickToBottom,
  isNearBottom,
  onScroll: updateScrollAnchor,
  onWheel,
  onKeydown,
  onPointerdown,
  onContentResize: maintainScrollPosition,
  pauseFollowing,
} = useMessageScrollAnchor({
  container: messagesContainer,
  autoScroll: () => settings.value.uiPreferences.autoScroll,
  threshold: () => settings.value.uiPreferences.autoScrollThreshold,
  resolveMessageOffset: (id) => {
    const slot = getMessageSlot(id);
    const container = messagesContainer.value;
    if (!slot || !container) return;
    return (
      slot.getBoundingClientRect().top - container.getBoundingClientRect().top
    );
  },
});

// 暴露滚动容器供外部使用
const getScrollElement = () => messagesContainer.value;

// 暴露消息区当前宽度 (CSS px), 用于截图对话框 auto 模式采样
// 取滚动容器的 clientWidth (含左右内边距), 与用户视觉宽度一致
const getMessageAreaWidth = (): number => {
  return messagesContainer.value?.clientWidth ?? 0;
};

const { vMessageSize, layoutRevision } = useMessageHeights({
  readingArea,
  container: messagesInnerContainer,
  preferences: () => settings.value.uiPreferences,
  appearance: () => [
    settings.value.uiPreferences,
    settings.value.regexConfig,
    props.richTextStyleOptions,
    props.userRichTextStyleOptions,
    props.llmThinkRules,
    props.readonly,
  ],
  sessionId: () => scopedSessionId.value ?? props.sessionIndex?.id,
  screenshotMode: () => screenshotMode.value,
  onWidthChange: preserveReadingPosition,
});
provide(rendererLayoutRevisionKey, layoutRevision);

// 当前可见的消息索引 (1-based)
const currentVisibleIndex = ref(0);
const isAtBottom = ref(true);

// -------------------- ResizeObserver：内容高度变化时自动跟随底部 --------------------
let resizeObserver: ResizeObserver | null = null;
const onContentResize = () => {
  // 首次展开历史正文时，浏览器锚定可能被本帧的行高更新抑制。
  // 先按上一次阅读快照补偿，再记录布局完成后的可见消息。
  maintainScrollPosition();
  // content-visibility 展开可能只改变消息坐标，scrollTop 保持原值。
  updateVisibleIndex();
  readingArea.refresh();
};

const setupResizeObserver = () => {
  disconnectResizeObserver();
  if (!listActive.value) return;
  const inner = messagesInnerContainer.value;
  if (!inner && !compressionTaskContainer.value) return;

  resizeObserver = new ResizeObserver(onContentResize);
  if (inner) resizeObserver.observe(inner);
  if (compressionTaskContainer.value)
    resizeObserver.observe(compressionTaskContainer.value);
};

const disconnectResizeObserver = () => {
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
};

watch(
  [messagesInnerContainer, compressionTaskContainer],
  () => {
    setupResizeObserver();
  },
  { flush: "post" }
);

onMounted(() => {
  setupResizeObserver();
  // 初始加载时如果已有消息，滚动到底部
  if (messagesContainer.value && props.messages.length > 0) {
    shouldStickToBottom.value = true;
    messagesContainer.value.scrollTop = messagesContainer.value.scrollHeight;
  }
});

onBeforeUnmount(() => {
  disconnectResizeObserver();
});

// 滚动到底部
const scrollToBottom = useThrottleFn((forceInstant = false) => {
  nextTick(() => {
    if (
      messagesContainer.value &&
      shouldStickToBottom.value &&
      settings.value.uiPreferences.autoScroll
    ) {
      const container = messagesContainer.value;
      const targetTop = container.scrollHeight;

      // 如果已经非常接近底部，或者强制立即跳转，或者关闭了平滑滚动
      const isAlreadyAtBottom =
        Math.abs(container.scrollTop + container.clientHeight - targetTop) < 12;

      if (
        forceInstant ||
        isAlreadyAtBottom ||
        !settings.value.uiPreferences.smoothAutoScroll
      ) {
        container.scrollTop = targetTop;
      } else {
        container.scrollTo({ top: targetTop, behavior: "smooth" });
      }
    }
  });
}, 50);

// 滚动到底部（供 Navigator 使用）
const scrollToEnd = () => {
  cancelResume();
  shouldStickToBottom.value = true;
  if (messagesContainer.value) {
    const maxScroll =
      messagesContainer.value.scrollHeight -
      messagesContainer.value.clientHeight;
    messagesContainer.value.scrollTop = Math.max(0, maxScroll);
  }
};

// 滚动到顶部
const scrollToTop = () => {
  pauseFollowing();
  if (messagesContainer.value) {
    messagesContainer.value.scrollTo({ top: 0, behavior: "smooth" });
  }
};
// Row shells keep navigable geometry while their content is outside the reading range.
function getMessageSlot(id: string): Element | undefined {
  const row = renderedRows.get(id);
  return row && messagesInnerContainer.value?.children[row.index];
}

const MESSAGE_NAVIGATION_OFFSET = 120;

function updateCompressionCrossings(referenceY: number, atBottom: boolean) {
  const crossed = new Set<string>();
  if (!atBottom) {
    for (const point of compressionPoints.value) {
      const slot = getMessageSlot(point.anchorNodeId);
      if (slot && slot.getBoundingClientRect().top > referenceY)
        crossed.add(point.id);
    }
  }
  const previous = crossedCompressionIds.value;
  if (
    previous.size !== crossed.size ||
    [...crossed].some((id) => !previous.has(id))
  ) {
    crossedCompressionIds.value = crossed;
  }
}

// 滚动到指定消息
const scrollToMessageId = async (id: string) => {
  const sessionId = viewSessionId.value;
  // Search and external message links can address a source hidden by either level.
  for (let level = 0; level < 2; level++) {
    const row = presentation.value.rows.get(id);
    const slot = row && presentation.value.slots[row.index];
    if (!slot || slot.kind === "message" || slot.kind === "records" || slot.expanded) break;
    processChoices.set(slot.id, true);
    await nextTick();
    if (sessionId !== viewSessionId.value) return;
  }
  if (getMessageSlot(id)) {
    navigateToMessage({ id, offset: MESSAGE_NAVIGATION_OFFSET });
    const step = getMessageSlot(id)?.querySelector<HTMLElement>(
      `.process-step-shell[data-message-id="${CSS.escape(id)}"]`
    );
    const viewport = step?.closest<HTMLElement>(".process-viewport");
    if (step && viewport) {
      viewport.scrollTop +=
        step.getBoundingClientRect().top -
        viewport.getBoundingClientRect().top -
        24;
    }
    readingArea.refresh();
  }
};

// 导航点与物理消息行分开，紧凑模式下覆盖整段提问与回复。
function scrollToNavigation(direction: "next" | "prev") {
  pauseFollowing();
  const container = messagesContainer.value;
  if (!container) return;
  const index =
    Math.max(0, navigationIndex.value - 1) + (direction === "next" ? 1 : -1);
  const point = navigationPoints.value[index];
  if (point) scrollToMessageId(point.anchorNodeId);
  else if (direction === "next") scrollToEnd();
  else scrollToTop();
}
const scrollToNext = () => scrollToNavigation("next");
const scrollToPrev = () => scrollToNavigation("prev");

// 更新当前可见索引
const updateVisibleIndex = () => {
  if (!messagesContainer.value || props.messages.length === 0) {
    isAtBottom.value = true;
    currentVisibleIndex.value = 0;
    navigationIndex.value = 0;
    if (crossedCompressionIds.value.size)
      crossedCompressionIds.value = new Set();
    rememberReadingAnchor(null);
    return;
  }
  const container = messagesContainer.value;
  const containerRect = container.getBoundingClientRect();
  const referenceY = containerRect.top + MESSAGE_NAVIGATION_OFFSET + 2;
  const atBottom =
    container.scrollHeight - container.clientHeight - container.scrollTop <= 2;
  isAtBottom.value = atBottom;
  updateCompressionCrossings(referenceY, atBottom);
  if (
    isNearBottom.value &&
    shouldStickToBottom.value &&
    settings.value.uiPreferences.autoScroll
  ) {
    currentVisibleIndex.value = props.messages.length;
    navigationIndex.value = navigationPoints.value.length;
    rememberReadingAnchor(null);
    return;
  }

  const slots = messagesInnerContainer.value?.children;
  if (!slots?.length) return;
  const centerY = containerRect.top + containerRect.height / 2;

  // 按物理行二分查找，记录行和过程入口共用源消息。
  let low = 0;
  let high = slots.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (slots[mid].getBoundingClientRect().bottom < centerY) low = mid + 1;
    else high = mid;
  }
  currentVisibleIndex.value = isNearBottom.value
    ? props.messages.length
    : (sourceIndices.value.get(presentation.value.slots[low]?.message.id) ??
        0) + 1;
  // 用源节点归属找当前刻度，覆盖摘要从问答中间切开的情况。
  let lineLow = 0;
  let lineHigh = slots.length;
  while (lineLow < lineHigh) {
    const mid = (lineLow + lineHigh) >>> 1;
    if (slots[mid].getBoundingClientRect().top <= referenceY) lineLow = mid + 1;
    else lineHigh = mid;
  }
  const lineMessage =
    presentation.value.slots[Math.max(0, lineLow - 1)]?.message;
  const baseIndex =
    lineMessage && presentation.value.navigationByNodeId.get(lineMessage.id);
  navigationIndex.value = !navigationPoints.value.length
    ? 0
    : atBottom
      ? navigationPoints.value.length
      : (baseIndex === undefined ? 0 : navigation.value.indices[baseIndex]) + 1;
  const message = presentation.value.slots[low];
  if (message) {
    rememberReadingAnchor({
      id: message.kind === "turn" || message.kind === "records" ? message.id : message.message.id,
      offset: slots[low].getBoundingClientRect().top - containerRect.top,
    });
  }
};

watch(
  isCompactMode,
  () => {
    preserveReadingPosition();
    nextTick(updateVisibleIndex);
  },
  { flush: "pre" }
);
// Snapshot changes and completion can fold several source nodes in one update.
watch(
  () =>
    presentation.value.slots
      .map((slot) => `${slot.id}:${slot.expanded}`)
      .join("\0"),
  () => {
    if (!togglingProcess) preserveReadingPosition();
  },
  { flush: "pre" }
);
watch(
  presentation,
  (value) => {
    renderedRows = value.rows;
    maintainScrollPosition();
    updateVisibleIndex();
    readingArea.refresh();
  },
  { flush: "post" }
);
watch(navigationPoints, () => nextTick(updateVisibleIndex), { flush: "post" });
watch(viewSessionId, () => {
  crossedCompressionIds.value = new Set();
});

// 上翻记录时暂停整个列表的贴底跟随，避免续答把正在读的卡片推出视口。
function onRecordScroll(event: Event) {
  const paper = event.target;
  if (!(paper instanceof HTMLElement) || !paper.matches(".record-paper, .native-arguments, .args-content-wrapper, .tool-result-text, .vcp-daily-note-content")) return;
  if (paper.scrollHeight - paper.clientHeight - paper.scrollTop <= 12) return;
  pauseFollowing();
  const row = paper.closest<HTMLElement>(".message-slot");
  const container = messagesContainer.value;
  if (row?.dataset.messageId && container)
    rememberReadingAnchor({ id: row.dataset.messageId, offset: row.getBoundingClientRect().top - container.getBoundingClientRect().top });
}

// 滚动事件处理
const onScroll = () => {
  if (!messagesContainer.value) return;
  const container = messagesContainer.value;
  // 阻断水平滚动，同时保留内容增长前的底部跟随意图。
  if (container.scrollLeft !== 0) container.scrollLeft = 0;
  updateScrollAnchor();

  updateVisibleIndex();
  readingArea.refresh();
};

/**
 * 激活底部锁定并立即滚动到底部。
 * ResizeObserver 会在后续内容高度变化（content-visibility 渐进渲染）时自动跟随。
 */
const activateBottomLock = () => {
  cancelResume();
  shouldStickToBottom.value = true;
  isNearBottom.value = true;
  nextTick(() => {
    if (messagesContainer.value && shouldStickToBottom.value) {
      messagesContainer.value.scrollTop = messagesContainer.value.scrollHeight;
    }
    updateVisibleIndex();
    // 确保 ResizeObserver 已连接（消息容器可能刚从 v-if 中出现）
    if (!resizeObserver && messagesInnerContainer.value) {
      setupResizeObserver();
    }
  });
};

// 监听会话切换
watch(
  () => props.sessionIndex?.id,
  (newId, oldId) => {
    if (newId !== oldId && newId) {
      if (props.messages.length > 0) {
        // 消息已就绪，激活底部锁定（ResizeObserver 会处理后续渲染导致的高度增长）
        pendingInitialScroll.value = false;
        activateBottomLock();
      } else {
        // 消息还没加载（异步加载 detail），挂起等待
        pendingInitialScroll.value = true;
      }
    }
  },
  { flush: "post" }
);

// 监听消息变化，自动滚动
watch(
  () => props.messages.length,
  (newLength, oldLength) => {
    if (!settings.value.uiPreferences.autoScroll) return;

    const isNewMessage = newLength !== oldLength;

    if (isNewMessage) {
      // 消息从空变为非空：首次加载场景（刷新页面/打开应用恢复会话）
      if (oldLength === 0 && newLength > 0 && pendingInitialScroll.value) {
        pendingInitialScroll.value = false;
        activateBottomLock();
        return;
      }

      if (shouldStickToBottom.value || newLength === 1) {
        // 新消息加入时，如果原本就在底部，激活底部锁定
        shouldStickToBottom.value = true;
        scrollToBottom(true);
      }
    }
  }
);

watch(
  () => props.messages,
  () => {
    if (
      navigationTargetId.value &&
      !presentation.value.rows.has(navigationTargetId.value)
    ) {
      cancelResume();
      rememberReadingAnchor(null);
    }
    if (shouldStickToBottom.value) scrollToBottom();
  }
);

// 事件处理
// 将作用域会话注入带 options 的生成动作（无作用域时保持原样）
type GenerationOptions = {
  modelId?: string;
  profileId?: string;
  agentId?: string;
  sessionId?: string;
};
type NativeArgumentEdit = import("@/shared/chat/native-tool-history").NativeArgumentEdit;

function withScopedSession(
  options?: GenerationOptions
): GenerationOptions | undefined {
  const sessionId = scopedSessionId.value;
  if (!sessionId) return options;
  return { ...options, sessionId };
}

const handleReparseTools = async (
  nodeId: string,
  options?: { modelId?: string; profileId?: string }
) => {
  if (isSessionReadOnly.value) return;
  try {
    const { customMessage } = await import("@/utils/customMessage");
    const temporaryModel =
      options?.modelId && options?.profileId
        ? { modelId: options.modelId, profileId: options.profileId }
        : null;
    const sessionId = scopedSessionId.value;
    const accepted = sessionId
      ? await store.reparseNodeToolsInSession(nodeId, sessionId, { temporaryModel })
      : await store.reparseNodeTools(nodeId, { temporaryModel });
    if (accepted) customMessage.success("已提交工具重新解析");
  } catch (error) {
    const { createModuleLogger } = await import("@utils/logger");
    const logger = createModuleLogger("MessageList");
    logger.error("重新解析工具失败", error);
    const { customMessage } = await import("@/utils/customMessage");
    customMessage.error(error instanceof Error ? error.message : "重新解析失败");
  }
};

// 切换和新建版本共用这条路径。数据真正替换时从旧 DOM 取位置，异步创建期间仍可滚动。
async function changeBranch(
  source: ChatMessageNode,
  change: () => void | Promise<void>
) {
  if (isSessionReadOnly.value) return;
  const sessionId = viewSessionId.value;
  const slot = getMessageSlot(source.id);
  const container = messagesContainer.value;
  if (!slot || !container) return change();

  const stop = watch(
    () => props.messages,
    (messages) => {
      if (
        !slot.isConnected ||
        !listActive.value ||
        sessionId !== viewSessionId.value
      )
        return;
      const target = messages.find(
        (node) =>
          !node.metadata?.isPresetDisplay && node.parentId === source.parentId
      );
      if (!target || target.id === source.id) return;
      const rect = slot.getBoundingClientRect();
      const viewport = container.getBoundingClientRect();
      if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) return;
      const offset = rect.top - viewport.top;
      pauseFollowing();
      nextTick(() => {
        if (sessionId === viewSessionId.value && getMessageSlot(target.id)) {
          navigateToMessage({ id: target.id, offset });
          readingArea.refresh();
        }
      });
    },
    { flush: "sync" }
  );
  try {
    await change();
    await nextTick();
  } finally {
    stop();
  }
}

interface ListEmits {
  (e: "screenshot", messageId: string): void;
}
const emit = defineEmits<ListEmits>();

const actionCache = new WeakMap<
  ChatMessageNode,
  ReturnType<typeof createMessageActions>
>();
function messageActions(msg: ChatMessageNode) {
  let actions = actionCache.get(msg);
  if (!actions) {
    actions = createMessageActions(msg);
    actionCache.set(msg, actions);
  }
  return actions;
}
function createMessageActions(msg: ChatMessageNode) {
  type RequestOptions = Parameters<typeof store.regenerateFromNode>[1];
  return {
    delete: () => guardedStore.deleteMessage(msg.id, scopedSessionId.value),
    regenerate: (options: RequestOptions) =>
      guardedStore.regenerateFromNode(msg.id, withScopedSession(options)),
    "switch-sibling": (direction: "prev" | "next") =>
      changeBranch(msg, () =>
        guardedStore.switchToSiblingBranch(
          msg.id,
          direction,
          scopedSessionId.value
        )
      ),
    "switch-branch": (id: string) =>
      changeBranch(msg, () =>
        guardedStore.switchBranch(id, scopedSessionId.value)
      ),
    "toggle-enabled": () =>
      guardedStore.toggleNodeEnabled(msg.id, scopedSessionId.value),
    edit: (
      content: string | ChatMessageNode["content"],
      attachments?: Asset[],
      virtualAttachments?: ChatMessageNode["virtualAttachments"],
      nativeArgumentEdits?: NativeArgumentEdit[],
      operation?: object
    ) =>
      guardedStore.editMessage(
        msg.id,
        content,
        attachments,
        scopedSessionId.value,
        virtualAttachments,
        nativeArgumentEdits,
        operation
      ),
    "save-to-branch": (
      content: string | ChatMessageNode["content"],
      attachments?: Asset[],
      virtualAttachments?: ChatMessageNode["virtualAttachments"],
      nativeArgumentEdits?: NativeArgumentEdit[],
      operation?: object
    ) =>
      changeBranch(msg, () =>
        guardedStore.createBranchFromEdit(
          msg.id,
          content,
          attachments,
          scopedSessionId.value,
          virtualAttachments ? { virtualAttachments } : undefined,
          nativeArgumentEdits,
          operation
        )
      ),
    abort: () => guardedStore.abortNodeGeneration(msg.id),
    continue: (options: RequestOptions) =>
      guardedStore.continueGeneration(msg.id, withScopedSession(options)),
    "create-branch": () =>
      changeBranch(msg, () =>
        guardedStore.createBranch(msg.id, scopedSessionId.value)
      ),
    "analyze-context": () => {
      guardedStore.contextAnalyzerNodeId = msg.id;
      guardedStore.contextAnalyzerVisible = true;
    },
    "reparse-tools": (options: Parameters<typeof handleReparseTools>[1]) =>
      handleReparseTools(msg.id, options),
    screenshot: () => emit("screenshot", msg.id),
    "compress-to-here": () => {
      if (
        isSessionReadOnly.value ||
        !props.sessionIndex ||
        !props.sessionDetail
      )
        return;
      const model = inputManager.getDraftSnapshot(
        viewSessionId.value
      ).temporaryModel;
      void manualCompress(
        props.sessionIndex,
        props.sessionDetail,
        msg.id,
        model ?? undefined
      )
        .then((result) => {
          if (result.failureReason === "request-failed")
            customMessage.error(
              result.error || "上下文压缩失败，请检查模型设置后重试"
            );
        })
        .catch((error) => {
          compressionErrors.handle(error, { showToUser: false });
          customMessage.error(
            error instanceof Error ? error.message : "上下文压缩失败，请重试"
          );
        });
    },
    "update-translation": (
      translation: NonNullable<ChatMessageNode["metadata"]>["translation"]
    ) =>
      guardedStore.updateMessageTranslation(
        msg.id,
        translation,
        scopedSessionId.value
      ),
    "update-content": (content: string) =>
      guardedStore.editMessage(
        msg.id,
        content,
        undefined,
        scopedSessionId.value
      ),
    "update-role": (role: ChatMessageNode["role"]) =>
      guardedStore.updateNodeData(msg.id, { role }, scopedSessionId.value),
  };
}

const embeddedRows = new WeakMap<
  MessagePresentationRow,
  MessagePresentationRow[]
>();
function embeddedRow(row: MessagePresentationRow, last: boolean) {
  let variants = embeddedRows.get(row);
  if (!variants) {
    variants = [false, true].map((tail) => ({
      ...row,
      first: false,
      last: tail,
      grouped: true,
    }));
    embeddedRows.set(row, variants);
  }
  return variants[Number(last)];
}

const preparationByNode = computed(() => {
  if (screenshotMode.value || viewSessionId.value !== store.currentSessionId)
    return;
  const pending = store.currentGenerationPreparations;
  if (pending.length)
    return new Map(pending.map((run) => [run.nodeId, run.message]));
});

function rowProps(
  message: ChatMessageNode,
  row: MessagePresentationRow,
  group: MessagePresentationGroup,
  embedded = false,
  last = false
) {
  const index = sourceIndices.value.get(message.id) ?? 0;
  const next = props.messages[index + 1];
  const layout = getMessageLayout(index);
  return {
    sessionIndex: props.sessionIndex,
    sessionDetail: props.sessionDetail,
    message,
    pairedToolResult: next?.role === "tool" && next.parentId === message.id &&
      presentation.value.rows.has(next.id) ? next : undefined,
    preparation: preparationByNode.value?.get(message.id),
    messageDepth: props.messages.length - 1 - index,
    screenshotMode: screenshotMode.value,
    readonly: isSessionReadOnly.value,
    llmThinkRules: props.llmThinkRules,
    richTextStyleOptions:
      message.role === "user"
        ? props.userRichTextStyleOptions || props.richTextStyleOptions
        : props.richTextStyleOptions,
    bubbleLayout: bubbleLayout.value,
    layout,
    siblingInfo: getMessageSiblings(message.id),
    compressed: compressedNodeIds.value.has(message.id),
    showAvatar: showAvatar.value,
    hideHeaderAvatar: shouldHideHeaderAvatar.value,
    outsideHeader:
      !embedded && shouldUseOutsideHeader(row.grouped ? group.actor : message, layout),
    presentation: embedded ? embeddedRow(row, last) : row,
    group,
    characterCounts,
    actions: messageActions(message),
    segmentSelected: selectedSegment.value === message.id,
    embedded,
  };
}
async function toggleProcess(slot: MessageProcessSlot, button: HTMLElement) {
  const container = messagesContainer.value;
  if (!container) return;
  const sessionId = viewSessionId.value;
  const offset =
    button.getBoundingClientRect().top - container.getBoundingClientRect().top;
  pauseFollowing();
  togglingProcess = true;
  processChoices.set(slot.id, !slot.expanded);
  // A merged turn can become several groups when the next batch includes prose.
  if (slot.kind === "process")
    processChoices.set(`process:${slot.message.id}`, !slot.expanded);
  await nextTick();
  togglingProcess = false;
  if (sessionId !== viewSessionId.value || !button.isConnected) return;
  cancelResume();
  // Compensate after shrinkage clamps scrollTop, using the still-mounted header.
  container.scrollTop +=
    button.getBoundingClientRect().top -
    container.getBoundingClientRect().top -
    offset;
  updateVisibleIndex();
  const row = getMessageSlot(slot.id);
  if (row)
    navigateToMessage({
      id: slot.id,
      offset:
        row.getBoundingClientRect().top - container.getBoundingClientRect().top,
    });
  readingArea.refresh();
}

defineExpose({
  scrollToBottom,
  scrollToEnd,
  scrollToTop,
  scrollToNext,
  scrollToPrev,
  scrollToMessageId,
  getScrollElement,
  isAtBottom,
  currentVisibleIndex,
  navigationPoints,
  navigationIndex,
  isCompactMode,
  getMessageAreaWidth,
  getProcessChoices: () => {
    const result = snapshot();
    for (const slot of presentation.value.slots)
      if (slot.kind === "turn" || slot.kind === "process") result.set(slot.id, !!slot.expanded);
    return result;
  },
});
</script>

<template>
  <div
    class="message-list-container"
    :class="{
      'is-compact': isCompactMode,
      'has-navigator':
        settings.uiPreferences.showMessageNavigator && !screenshotMode,
    }"
  >
    <div
      ref="messagesContainer"
      class="message-list"
      :style="{
        overflowAnchor:
          (shouldStickToBottom && settings.uiPreferences.autoScroll) ||
          navigationTargetId
            ? 'none'
            : 'auto',
      }"
      @click="clearSegmentOnBackground"
      @keydown.esc="selectedSegment = undefined"
      @scroll="onScroll"
      @scroll.capture="onRecordScroll"
      @wheel.passive="onWheel"
      @keydown="onKeydown"
      @pointerdown="onPointerdown"
    >
      <div v-if="messages.length === 0" class="empty-state">
        <p>👋 开始新的对话吧！</p>
      </div>

      <MessageGroupBackgrounds
        v-else
        :groups="presentation.groups"
        :layout="bubbleLayout"
        :show-avatar="showAvatar"
        :selected-group="
          selectedSegment &&
          presentation.slots[
            presentation.rows.get(selectedSegment)?.index ?? -1
          ]?.kind === 'message'
            ? presentation.rows.get(selectedSegment)?.groupId
            : undefined
        "
        :interactive="!screenshotMode"
        :text-groups="textSelectedGroups"
      >
        <div
          ref="messagesInnerContainer"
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
            :key="
              slot.kind === 'process' ? 'process:' + slot.message.id : slot.id
            "
            v-message-size="{
              message:
                slot.kind === 'message'
                  ? slot.message
                  : { ...slot.message, id: slot.id },
              aggregate: slot.kind !== 'message',
              eager: !!slot.active || index === presentation.slots.length - 1,
              presentation:
                rowLayoutKeys.get(slot.id) +
                (selectedSegment === slot.message.id ? ':selected' : ''),
            }"
            v-bind="
              rowProps(
                slot.message,
                presentation.rows.get(slot.id)!,
                presentation.groupById.get(slot.groupId)!
              )
            "
            :data-message-id="slot.id"
            :segment-selected="
              slot.kind === 'message' && selectedSegment === slot.message.id
            "
            :class="{
              'text-selected':
                !screenshotMode && textSelectedGroups.has(slot.groupId),
            }"
            @select-segment="selectedSegment = $event"
          >
            <template
              v-if="slot.kind !== 'message'"
              #default="{ toolbarTarget, pairedToolResult }"
            >
              <NativeRecordCards
                v-if="slot.kind === 'records'"
                :message="slot.message"
                :screenshot-mode="screenshotMode"
                :session-detail="sessionDetail"
                :paired-tool-result="pairedToolResult"
              />
              <MessageProcess
                v-else
                :process="slot"
                @toggle="toggleProcess(slot, $event)"
              >
                <MessageProcessRows
                  :process="slot"
                  :rows="presentation.sourceRows"
                  :group="presentation.groupById.get(slot.groupId)!"
                  :last="presentation.rows.get(slot.id)!.last"
                  :screenshot-mode="screenshotMode"
                  :toolbar-target="toolbarTarget"
                  :row-props="rowProps"
                  @select-segment="selectedSegment = $event"
                />
              </MessageProcess>
            </template>
          </MessageRow>
        </div>
      </MessageGroupBackgrounds>
      <div
        v-if="compressionTask && !screenshotMode"
        ref="compressionTaskContainer"
      >
        <ContextCompressionTask
          :task="compressionTask"
          :readonly="isSessionReadOnly"
          @cancel="guardedStore.cancelContextCompression(viewSessionId)"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.message-list-container.has-navigator .message-list {
  padding-right: 56px;
}

.message-list-container {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.message-list {
  flex: 1 1 0%; /* 强制 flex-basis 为 0，防止内容反向撑开 */
  height: 0; /* 配合 flex: 1，确保高度完全受父级支配 */
  overflow-y: auto;
  /* 阅读历史时由浏览器抵消屏外消息从占位高度到真实高度的变化。
   * 底部跟随与分支定位期间通过内联样式接管滚动。 */
  overflow-anchor: auto;
  /* 彻底阻断滚动链传播，防止滚动溢出到 App 容器 */
  overscroll-behavior: contain;
  /* 渲染隔离：size 确保内容高度变化不触发父级重排，layout 和 paint 提升渲染性能 */
  contain: size layout paint;
  /* 为末条消息下方的浮层操作栏保留完整空间。 */
  --message-list-bottom-space: 64px;
  padding: var(--chat-message-top-space, 120px) 20px
    var(--message-list-bottom-space) 28px;
}

.messages-container {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.messages-container.continuous-flow {
  gap: 0;
}

/*
 * 整行消息使用 content-visibility 开启虚拟渲染，绘制边界覆盖外置操作栏。
 * 在 Vite 8 / Lightning CSS 环境下，确保这些现代属性不被误删或优化掉
 */
.messages-container > .message-slot {
  /* 阅读区显式 visible 时保留 auto 原有的布局与绘制隔离。 */
  contain: layout style paint;
  /* 浮层按实际高度扩展绘制边界，换行时保留全部操作和按钮阴影。 */
  overflow-clip-margin: var(--message-toolbar-clip-margin, 48px);
  content-visibility: auto !important;
  contain-intrinsic-size: none 500px !important;
}

/* 最后一项消息禁用虚拟渲染，确保底部锚定计算准确，防止滚动回弹 */
.messages-container > .message-slot:last-child {
  content-visibility: visible !important;
}

.empty-state {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-color-light);
  font-size: 16px;
}

.message-list::-webkit-scrollbar {
  width: 8px;
}

.message-list::-webkit-scrollbar-track {
  background: transparent;
  border-radius: 4px;
}

.message-list::-webkit-scrollbar-thumb {
  background: transparent;
  border-radius: 4px;
  transition: background-color 0.2s ease;
}

.message-list:hover::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb-color);
}
</style>
