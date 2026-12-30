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
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  watch,
} from "vue";
import { useElementBounding, useWindowSize } from "@vueuse/core";
import {
  getSlashCommands,
  filterCommands,
  applyCommand,
} from "../../services/slashCommandService";
import type {
  SlashCommandItem,
  ChatInputContext,
} from "../../types/slash-command";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { createModuleLogger } from "@/utils/logger";
import SlashCommandRow from "./SlashCommandRow.vue";
import {
  activeSessionMentions,
  mentionRanges,
  type SessionMentions,
} from "@/shared/chat/session-mentions";
import {
  sameMentionBindings,
  sessionMentionQuery,
  useSessionMentionEditor,
  type MentionEditorProps,
} from "./sessionMentionEditor";
import { sessionMentionIcon } from "./sessionMentionWidgets";

const logger = createModuleLogger("ChatTextareaEditor");

interface Props extends MentionEditorProps {
  value: string;
  placeholder?: string;
  disabled?: boolean;
  height?: string | number;
  maxHeight?: string | number;
  sendKey?: "ctrl+enter" | "enter";
  isDetached?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  value: "",
  placeholder: "输入消息...",
  disabled: false,
  height: "auto",
  maxHeight: "70vh",
  sendKey: "ctrl+enter",
  isDetached: false,
});

const emit = defineEmits<{
  (e: "update:value", val: string): void;
  (e: "submit"): void;
  (e: "keydown", event: KeyboardEvent): void;
  (e: "paste", event: ClipboardEvent): void;
  (e: "mention-menu", visible: boolean): void;
  (e: "update-draft", text: string, mentions: SessionMentions): void;
}>();

const textareaEl = ref<HTMLTextAreaElement | null>(null);
const localValue = ref(props.value);
let localMentions = activeSessionMentions(props.value, props.sessionMentions);
let syncingFromProps = false;
const mentions = useSessionMentionEditor();
const shadowValue = computed(() => {
  if (localValue.value === "" || localValue.value.endsWith("\n")) {
    return `${localValue.value} `;
  }

  return localValue.value;
});

// ===== 撤销/重做栈 =====
interface HistoryEntry {
  value: string;
  mentions: SessionMentions;
  cursorStart: number;
  cursorEnd: number;
  undoExternal?: () => void;
  redoExternal?: () => void;
}

const MAX_HISTORY_SIZE = 100;
const undoStack: HistoryEntry[] = [];
const redoStack: HistoryEntry[] = [];
let isUndoRedoing = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let replacementCursor: { start: number; end: number } | undefined;

function getCursorPos(): { start: number; end: number } {
  const el = textareaEl.value;
  if (!el) return { start: 0, end: 0 };
  return { start: el.selectionStart, end: el.selectionEnd };
}

function pushToUndoStack(entry: HistoryEntry) {
  if (isUndoRedoing) return;
  // 值未变化不入栈
  if (
    undoStack.length > 0 &&
    undoStack[undoStack.length - 1].value === entry.value &&
    sameMentionBindings(
      undoStack[undoStack.length - 1].mentions,
      entry.mentions
    ) &&
    !entry.undoExternal
  )
    return;
  undoStack.push(entry);
  if (undoStack.length > MAX_HISTORY_SIZE) {
    undoStack.shift();
  }
  // 新变更清空重做栈
  redoStack.length = 0;
}

function commitCurrentState(saveSelection = false) {
  const { start, end } = getCursorPos();
  const previous = undoStack[undoStack.length - 1];
  if (
    saveSelection &&
    previous?.value === localValue.value &&
    sameMentionBindings(previous.mentions, localMentions)
  ) {
    previous.cursorStart = start;
    previous.cursorEnd = end;
    return;
  }
  pushToUndoStack({
    value: localValue.value,
    mentions: localMentions,
    cursorStart: start,
    cursorEnd: end,
  });
}

/** 刷出待提交的防抖状态 */
function flushDebouncedCommit() {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
    commitCurrentState();
  }
}

/** 用户输入防抖提交（400ms 合并快速连续输入为一次撤销步） */
function scheduleCommit() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    commitCurrentState();
    debounceTimer = null;
  }, 400);
}

function initHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
  const { start, end } = getCursorPos();
  undoStack.push({
    value: localValue.value,
    mentions: localMentions,
    cursorStart: start,
    cursorEnd: end,
  });
}

function handleUndo() {
  flushDebouncedCommit();
  if (undoStack.length <= 1) return; // 保留至少初始状态

  isUndoRedoing = true;
  const current = undoStack.pop()!;
  redoStack.push(current);
  current.undoExternal?.();

  const previous = undoStack[undoStack.length - 1];
  applyDraft(previous.value, previous.mentions);

  nextTick(() => {
    const el = textareaEl.value;
    if (el) {
      el.setSelectionRange(previous.cursorStart, previous.cursorEnd);
    }
    isUndoRedoing = false;
  });
}

function handleRedo() {
  flushDebouncedCommit();
  if (redoStack.length === 0) return;

  isUndoRedoing = true;
  const next = redoStack.pop()!;
  undoStack.push(next);
  next.redoExternal?.();

  applyDraft(next.value, next.mentions);

  nextTick(() => {
    const el = textareaEl.value;
    if (el) {
      el.setSelectionRange(next.cursorStart, next.cursorEnd);
    }
    isUndoRedoing = false;
  });
}

// ===== End 撤销/重做栈 =====

// 从外部同步
watch(
  () =>
    [props.value, props.sessionMentions, props.sessionMentionScope] as const,
  ([newVal, bindings, scope], [_oldVal, _oldBindings, oldScope]) => {
    const active = activeSessionMentions(newVal, bindings);
    if (
      scope !== oldScope ||
      newVal !== localValue.value ||
      !sameMentionBindings(active, localMentions)
    ) {
      flushDebouncedCommit();
      syncingFromProps = true;
      localMentions = active;
      localValue.value = newVal;
      syncingFromProps = false;
      if (scope !== oldScope) {
        initHistory();
        hideCompletion();
        return;
      }
      // 外部同步也入栈，保持与 CodeMirror 行为一致（发送清空后可 undo 回来）
      commitCurrentState();
    }
  }
);

// 向外 emit
function emitDraft() {
  if (props.sessionMentions !== undefined) {
    emit("update-draft", localValue.value, localMentions);
  } else if (localValue.value !== props.value) {
    emit("update:value", localValue.value);
  }
}

watch(
  localValue,
  (newVal) => {
    if (syncingFromProps) return;
    localMentions = activeSessionMentions(newVal, localMentions);
    emitDraft();
  },
  { flush: "sync" }
);

function applyDraft(text: string, bindings: SessionMentions) {
  localMentions = bindings;
  if (text === localValue.value) emitDraft();
  else localValue.value = text;
}

// ===== 斜杠命令浮层 =====

interface SlashState {
  visible: boolean;
  items: SlashCommandItem[];
  activeIndex: number;
  wordStart: number;
  wordEnd: number;
}

const slashState = ref<SlashState>({
  visible: false,
  items: [],
  activeIndex: 0,
  wordStart: 0,
  wordEnd: 0,
});

const slashListId = useId();
const slashList = ref<HTMLElement>();
const mentionState = ref<{
  from: number;
  to: number;
  items: ReturnType<typeof mentions.candidates>;
  activeIndex: number;
  reason?: string;
}>();
const bounds = useElementBounding(textareaEl);
const { height: viewportHeight } = useWindowSize();
const slashPopoverStyle = computed(() => {
  const above = bounds.top.value;
  const below = viewportHeight.value - bounds.bottom.value;
  const openAbove = above >= Math.min(280, below);
  return {
    left: `${bounds.left.value}px`,
    top: `${openAbove ? above - 4 : bounds.bottom.value + 4}px`,
    transform: openAbove ? "translateY(-100%)" : undefined,
    width: `${Math.min(540, bounds.width.value)}px`,
    maxHeight: `${Math.max(0, Math.min(280, (openAbove ? above : below) - 8))}px`,
  };
});
watch(() => !!mentionState.value, (visible) => {
  if (props.isDetached) emit("mention-menu", visible);
});
let slashRequest = 0;
let slashPending = false;

function hideCompletion() {
  mentionState.value = undefined;
  hideSlashPopover();
}

function detectCompletion() {
  const el = textareaEl.value;
  if (!el || props.disabled || el.selectionStart !== el.selectionEnd)
    return hideCompletion();
  const query = props.sessionMentions &&
    sessionMentionQuery(localValue.value, el.selectionStart);
  if (!query) {
    mentionState.value = undefined;
    return detectSlashTrigger();
  }
  hideSlashPopover();
  const reason = props.sessionMentionAvailability;
  const items = reason
    ? []
    : mentions.candidates(localValue.value, localMentions, query.query);
  mentionState.value =
    items.length || reason
      ? { ...query, items, reason, activeIndex: 0 }
      : undefined;
}

function insertSessionMention(
  sessionId: string,
  from = getCursorPos().end,
  to = from
) {
  if (props.disabled || props.sessionMentionAvailability) return;
  const result = mentions.insert(localValue.value, localMentions, sessionId);
  if (!result) return;
  hideCompletion();
  flushDebouncedCommit();
  commitCurrentState(true);
  const position = from + result.marker.length;
  applyDraft(
    localValue.value.slice(0, from) +
      result.marker +
      localValue.value.slice(to),
    result.bindings
  );
  pushToUndoStack({
    value: localValue.value,
    mentions: localMentions,
    cursorStart: position,
    cursorEnd: position,
  });
  void nextTick(() => {
    textareaEl.value?.focus();
    textareaEl.value?.setSelectionRange(position, position);
  });
}

function selectMention(index: number) {
  const state = mentionState.value;
  const item = state?.items[index];
  if (item && state) insertSessionMention(item.id, state.from, state.to);
}

// 触发检测：/ 必须位于行首或空白之后
function detectSlashTrigger() {
  const el = textareaEl.value;
  if (!el || props.disabled) return hideSlashPopover();
  const cursor = el.selectionStart;
  if (cursor !== el.selectionEnd) return hideSlashPopover();
  const textBefore = localValue.value.slice(0, cursor);
  const match = textBefore.match(/(^|\s)\/([^\s/]*)$/);
  if (!match) return hideSlashPopover();

  const word = match[2];
  const { currentAgentId } = useLlmChatUiState();
  const agentId = currentAgentId.value;
  const request = ++slashRequest;
  slashPending = true;
  getSlashCommands({
    agentId: agentId || undefined,
  }).then((all) => {
    if (request !== slashRequest) return;
    slashPending = false;
    if (
      props.disabled ||
      currentAgentId.value !== agentId ||
      document.activeElement !== el ||
      el.selectionStart !== cursor ||
      el.selectionEnd !== cursor ||
      localValue.value.slice(0, cursor) !== textBefore
    )
      return hideSlashPopover();
    const filtered = filterCommands(all, word);
    if (filtered.length === 0) return hideSlashPopover();
    slashState.value = {
      visible: true,
      items: filtered,
      activeIndex: 0,
      wordStart: cursor - word.length - 1, // 包含 "/"
      wordEnd: cursor,
    };
  });
}

function hideSlashPopover() {
  slashRequest++;
  slashPending = false;
  if (slashState.value.visible) {
    slashState.value.visible = false;
    slashState.value.items = [];
    slashState.value.activeIndex = 0;
  }
}

function moveSlashActive(delta: number) {
  const n = slashState.value.items.length;
  if (n === 0) return;
  slashState.value.activeIndex = (slashState.value.activeIndex + delta + n) % n;
  void nextTick(() =>
    slashList.value
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" })
  );
}

function buildChatInputContext(): ChatInputContext {
  const { currentAgentId } = useLlmChatUiState();
  const chatStore = useLlmChatStore();
  return {
    getValue: () => localValue.value,
    replaceValue: (text: string) => {
      flushDebouncedCommit();
      localValue.value = text;
      nextTick(() => {
        textareaEl.value?.focus();
      });
    },
    insertText: (text: string, from?: number, to?: number) => {
      flushDebouncedCommit();
      const textarea = textareaEl.value;
      if (!textarea) return;
      const start = from ?? textarea.selectionStart;
      const end = to ?? textarea.selectionEnd;
      localValue.value =
        localValue.value.slice(0, start) + text + localValue.value.slice(end);
      nextTick(() => {
        const newPos = start + text.length;
        textarea.setSelectionRange(newPos, newPos);
        textarea.focus();
      });
    },
    requestSubmit: () => emit("submit"),
    focus: () => textareaEl.value?.focus(),
    isDetached: props.isDetached,
    agentId: currentAgentId.value || undefined,
    sessionId: chatStore.currentSessionId || undefined,
  };
}

function applySlashCommand(item: SlashCommandItem) {
  if (slashPending || props.disabled) return;
  const { wordStart, wordEnd } = slashState.value;
  hideSlashPopover();

  // 移除已输入的 /词
  flushDebouncedCommit();
  localValue.value =
    localValue.value.slice(0, wordStart) + localValue.value.slice(wordEnd);
  nextTick(() => {
    textareaEl.value?.setSelectionRange(wordStart, wordStart);
    const ctx = buildChatInputContext();
    void applyCommand(item, ctx).catch((error) =>
      logger.warn("斜杠命令执行失败", error)
    );
  });
}

function selectSlashCommand(index: number) {
  const item = slashState.value.items[index];
  if (item) applySlashCommand(item);
}

// ===== End 斜杠命令浮层 =====

const handleInput = (event: Event) => {
  // 用户输入防抖入栈，通过 watch 同步到外部
  scheduleCommit();
  if (!(event as InputEvent).isComposing) detectCompletion();
};

function handleKeyup(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    if (slashPending || slashState.value.visible || mentionState.value)
      detectCompletion();
  }
}

const handleKeydown = (e: KeyboardEvent) => {
  emit("keydown", e);
  if (e.defaultPrevented) return;

  if (e.isComposing || e.keyCode === 229) return;

  const mention = mentionState.value;
  if (mention && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    const count = mention.items.length;
    if (
      e.key === "Escape" ||
      (count && ["ArrowDown", "ArrowUp", "Enter", "Tab"].includes(e.key))
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") hideCompletion();
      else if (e.key === "Enter" || e.key === "Tab")
        selectMention(mention.activeIndex);
      else {
        const step = e.key === "ArrowDown" ? 1 : -1;
        mention.activeIndex = (mention.activeIndex + step + count) % count;
        void nextTick(() =>
          slashList.value
            ?.querySelector('[aria-selected="true"]')
            ?.scrollIntoView({ block: "nearest" })
        );
      }
      return;
    }
  }

  handleEditingKey(e);
};

function handleEditingKey(e: KeyboardEvent) {
  // 斜杠命令浮层打开时优先处理导航键
  if (slashPending || slashState.value.visible) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      moveSlashActive(1);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      moveSlashActive(-1);
      return;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      selectSlashCommand(slashState.value.activeIndex);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      hideSlashPopover();
      return;
    }
  }

  // 拦截撤销/重做快捷键，使用自定义栈替代浏览器原生行为
  if ((e.ctrlKey || e.metaKey) && e.key === "z" && !e.shiftKey) {
    e.preventDefault();
    hideCompletion();
    handleUndo();
    return;
  }
  if (
    ((e.ctrlKey || e.metaKey) && e.key === "y") ||
    ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "Z")
  ) {
    e.preventDefault();
    hideCompletion();
    handleRedo();
    return;
  }

  if (props.sendKey === "ctrl+enter") {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      emit("submit");
    }
  } else if (props.sendKey === "enter") {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      emit("submit");
    }
  }
}

const handlePaste = (e: ClipboardEvent) => {
  // 粘贴前先刷出待提交状态，确保粘贴前快照已入栈
  flushDebouncedCommit();
  emit("paste", e);
};

onMounted(() => {
  initHistory();
});

onBeforeUnmount(() => {
  if (props.isDetached) emit("mention-menu", false);
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
});

// 暴露接口与 ChatCodeMirrorEditor 对齐
defineExpose({
  insertSessionMention,
  removeSessionMention: (key: string) => {
    if (props.disabled) return;
    const ranges = mentionRanges(localValue.value, localMentions).filter(
      (range) => range.key === key
    );
    if (!ranges.length) return;
    flushDebouncedCommit();
    commitCurrentState();
    let text = localValue.value;
    for (const { from, to } of ranges.reverse()) {
      text = text.slice(0, from) + text.slice(to);
    }
    localValue.value = text;
    const position = ranges[ranges.length - 1].from;
    pushToUndoStack({
      value: text,
      mentions: localMentions,
      cursorStart: position,
      cursorEnd: position,
    });
    void nextTick(() => {
      textareaEl.value?.focus();
      textareaEl.value?.setSelectionRange(position, position);
    });
  },
  setSessionMentionBranch: (key: string, leafId?: string) => {
    const current = localMentions[key];
    if (!current || props.disabled) return;
    flushDebouncedCommit();
    commitCurrentState();
    applyDraft(localValue.value, {
      ...localMentions,
      [key]: { ...current, pinnedLeafId: leafId, leafId: undefined },
    });
    commitCurrentState();
  },
  getSlashCommandContext: () =>
    textareaEl.value ? buildChatInputContext() : undefined,
  recordExternalChange: (undo: () => void, redo: () => void) => {
    flushDebouncedCommit();
    commitCurrentState();
    const { start, end } = getCursorPos();
    pushToUndoStack({
      value: localValue.value,
      mentions: localMentions,
      cursorStart: start,
      cursorEnd: end,
      undoExternal: undo,
      redoExternal: redo,
    });
  },
  focus: () => textareaEl.value?.focus(),
  setSelectionRange: (start: number, end: number) => {
    textareaEl.value?.setSelectionRange(start, end);
  },
  getSelectionRange: () => {
    if (!textareaEl.value) return { start: 0, end: 0 };
    return {
      start: textareaEl.value.selectionStart,
      end: textareaEl.value.selectionEnd,
    };
  },
  insertText: (text: string, from?: number, to?: number) => {
    const el = textareaEl.value;
    if (!el) return;
    flushDebouncedCommit();
    const insertFrom = from ?? el.selectionStart;
    const insertTo = to ?? el.selectionEnd;
    const before = localValue.value.slice(0, insertFrom);
    const after = localValue.value.slice(insertTo);
    localValue.value = before + text + after;
    // 移动光标到插入后 —— 必须在 nextTick 中执行，
    // 等 Vue v-model 将新值 flush 到 DOM 后再设置光标，
    // 否则浏览器在 textarea.value 被程序化写入时会重置光标到 0
    const newPos = insertFrom + text.length;
    // 程序化变更立即入栈
    pushToUndoStack({
      value: localValue.value,
      mentions: localMentions,
      cursorStart: newPos,
      cursorEnd: newPos,
    });
    nextTick(() => {
      el.setSelectionRange(newPos, newPos);
      el.focus();
    });
  },
  replaceRange: (
    text: string,
    from: number,
    to: number,
    recordHistory = true
  ) => {
    const el = textareaEl.value;
    if (!el) return;
    flushDebouncedCommit();
    const replaced = localValue.value.slice(from, to);
    const before = localValue.value.slice(0, from);
    const after = localValue.value.slice(to);
    const mapCursor = (pos: number, start: number, end: number) =>
      pos <= start
        ? pos
        : pos >= end
          ? pos + text.length - (end - start)
          : start + text.length;
    const cursor = replacementCursor ?? getCursorPos();
    replacementCursor = {
      start: mapCursor(cursor.start, from, to),
      end: mapCursor(cursor.end, from, to),
    };
    if (!recordHistory && replaced) {
      for (const entry of [...undoStack, ...redoStack]) {
        let start = entry.value.indexOf(replaced);
        while (start >= 0) {
          const end = start + replaced.length;
          entry.value =
            entry.value.slice(0, start) + text + entry.value.slice(end);
          entry.mentions = activeSessionMentions(entry.value, entry.mentions);
          entry.cursorStart = mapCursor(entry.cursorStart, start, end);
          entry.cursorEnd = mapCursor(entry.cursorEnd, start, end);
          start = entry.value.indexOf(replaced, start + text.length);
        }
      }
    }
    localValue.value = before + text + after;
    nextTick(() => {
      if (replacementCursor) {
        el.setSelectionRange(replacementCursor.start, replacementCursor.end);
        replacementCursor = undefined;
      }
      if (!recordHistory) return;
      const { start, end } = getCursorPos();
      pushToUndoStack({
        value: localValue.value,
        mentions: localMentions,
        cursorStart: start,
        cursorEnd: end,
      });
    });
  },
  getValue: () => localValue.value,
  undo: handleUndo,
  redo: handleRedo,
});
</script>

<template>
  <div
    class="textarea-wrapper"
    :style="{
      height: typeof height === 'number' ? height + 'px' : height,
      maxHeight: typeof maxHeight === 'number' ? maxHeight + 'px' : maxHeight,
    }"
  >
    <!-- 隐藏的影子层：与 textarea 完全相同的排版参数，用于撑开容器高度 -->
    <div class="shadow-renderer" aria-hidden="true">{{ shadowValue }}</div>
    <!-- 实际输入框 -->
    <textarea
      ref="textareaEl"
      v-model="localValue"
      class="chat-textarea-editor"
      data-testid="chat-message-editor"
      :class="{ disabled }"
      :placeholder="placeholder"
      :disabled="disabled"
      :aria-controls="
        slashState.visible || mentionState ? slashListId : undefined
      "
      :aria-activedescendant="
        mentionState?.items.length
          ? `${slashListId}-${mentionState.activeIndex}`
          : slashState.visible
            ? `${slashListId}-${slashState.activeIndex}`
            : undefined
      "
      @input="handleInput"
      @keydown="handleKeydown"
      @keyup="handleKeyup"
      @paste="handlePaste"
      @click="detectCompletion"
      @blur="hideCompletion"
      @compositionstart="hideCompletion"
    ></textarea>

    <Teleport to="body">
      <div
        v-if="mentionState"
        :id="slashListId"
        ref="slashList"
        class="slash-popover"
        :role="mentionState.reason ? 'status' : 'listbox'"
        aria-label="提及会话"
        :style="slashPopoverStyle"
        @mousedown.prevent
      >
        <div v-if="mentionState.reason" class="mention-availability">
          {{ mentionState.reason }}
        </div>
        <div
          v-for="(item, index) in mentionState.items"
          :id="`${slashListId}-${index}`"
          :key="item.id"
          class="mention-option"
          role="option"
          :aria-selected="index === mentionState.activeIndex"
          @click="selectMention(index)"
          @mouseenter="mentionState.activeIndex = index"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path :d="sessionMentionIcon" />
          </svg>
          <span class="mention-option-title">{{ item.title }}</span>
          <span class="mention-option-detail">{{ item.detail }}</span>
        </div>
      </div>
      <div
        v-else-if="slashState.visible"
        :id="slashListId"
        ref="slashList"
        class="slash-popover"
        role="listbox"
        aria-label="斜杠命令"
        :style="slashPopoverStyle"
        @mousedown.prevent
      >
        <SlashCommandRow
          v-for="(item, index) in slashState.items"
          :id="`${slashListId}-${index}`"
          :key="item.id"
          :item="item"
          :active="index === slashState.activeIndex"
          show-group
          role="option"
          :aria-selected="index === slashState.activeIndex"
          @click="selectSlashCommand(index)"
          @mouseenter="slashState.activeIndex = index"
        />
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.textarea-wrapper {
  position: relative;
  display: grid;
  width: 100%;
  min-height: 40px;
  box-sizing: border-box;
  overflow: hidden; /* 避免外层滚动，由 textarea 自身负责滚动 */
}

.shadow-renderer,
.chat-textarea-editor {
  /* 两者必须完全相同的排版参数，保证高度一致 */
  grid-area: 1 / 1;
  width: 100%;
  min-height: 40px;
  padding: 10px 14px;
  font-size: 14px;
  font-family: var(--el-font-family);
  line-height: 1.6;
  box-sizing: border-box;
  white-space: pre-wrap;
  word-break: break-all;
  overflow-wrap: break-word;
}

.shadow-renderer {
  visibility: hidden;
  height: auto;
  pointer-events: none;
  max-height: inherit; /* 继承 wrapper 的 max-height，防止无限撑开 grid track */
  overflow: hidden;
}

.chat-textarea-editor {
  background-color: transparent;
  border: none;
  outline: none;
  resize: none;
  color: var(--text-color);
  cursor: text;
  max-height: inherit; /* 继承 wrapper 的 max-height */
  overflow-y: auto; /* 允许 textarea 自身滚动 */
}

.chat-textarea-editor:focus {
  outline: none;
}

.chat-textarea-editor::placeholder {
  color: var(--text-color-light);
  font-style: normal;
}

.chat-textarea-editor.disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* 斜杠命令浮层 */
.slash-popover {
  position: fixed;
  z-index: 2000;
  box-sizing: border-box;
  overflow-y: auto;
  background: var(--container-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  box-shadow: var(--el-box-shadow-light);
  backdrop-filter: blur(var(--ui-blur));
  padding: 4px;
}
.mention-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 4px;
  cursor: pointer;
  color: var(--text-color);
}
.mention-option[aria-selected="true"] {
  background: var(--hover-bg);
  color: var(--primary-color);
}
.mention-option svg {
  flex: none;
}
.mention-option-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mention-option-detail,
.mention-availability {
  color: var(--text-color-secondary);
  font-size: 12px;
}
.mention-option-detail {
  flex: none;
  margin-inline-start: auto;
}
.mention-availability {
  padding: 6px 8px;
}
</style>
