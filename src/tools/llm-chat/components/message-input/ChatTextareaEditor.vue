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

const logger = createModuleLogger("ChatTextareaEditor");

interface Props {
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
}>();

const textareaEl = ref<HTMLTextAreaElement | null>(null);
const localValue = ref(props.value);
const shadowValue = computed(() => {
  if (localValue.value === "" || localValue.value.endsWith("\n")) {
    return `${localValue.value} `;
  }

  return localValue.value;
});

// ===== 撤销/重做栈 =====
interface HistoryEntry {
  value: string;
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

function commitCurrentState() {
  const { start, end } = getCursorPos();
  pushToUndoStack({
    value: localValue.value,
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
  localValue.value = previous.value;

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

  localValue.value = next.value;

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
  () => props.value,
  (newVal) => {
    if (newVal !== localValue.value) {
      flushDebouncedCommit();
      localValue.value = newVal;
      // 外部同步也入栈，保持与 CodeMirror 行为一致（发送清空后可 undo 回来）
      nextTick(() => {
        const { start, end } = getCursorPos();
        pushToUndoStack({ value: newVal, cursorStart: start, cursorEnd: end });
      });
    }
  }
);

// 向外 emit
watch(localValue, (newVal) => {
  if (newVal !== props.value) {
    emit("update:value", newVal);
  }
});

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
let slashRequest = 0;
let slashPending = false;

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
  if (!(event as InputEvent).isComposing) detectSlashTrigger();
};

function handleKeyup(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
    if (slashPending || slashState.value.visible) detectSlashTrigger();
  }
}

const handleKeydown = (e: KeyboardEvent) => {
  emit("keydown", e);
  if (e.defaultPrevented) return;

  if (e.isComposing || e.keyCode === 229) return;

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
    handleUndo();
    return;
  }
  if (
    ((e.ctrlKey || e.metaKey) && e.key === "y") ||
    ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "Z")
  ) {
    e.preventDefault();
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
};

const handlePaste = (e: ClipboardEvent) => {
  // 粘贴前先刷出待提交状态，确保粘贴前快照已入栈
  flushDebouncedCommit();
  emit("paste", e);
};

onMounted(() => {
  initHistory();
});

onBeforeUnmount(() => {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
});

// 暴露接口与 ChatCodeMirrorEditor 对齐
defineExpose({
  getSlashCommandContext: () =>
    textareaEl.value ? buildChatInputContext() : undefined,
  recordExternalChange: (undo: () => void, redo: () => void) => {
    flushDebouncedCommit();
    commitCurrentState();
    const { start, end } = getCursorPos();
    pushToUndoStack({
      value: localValue.value,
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
      :aria-controls="slashState.visible ? slashListId : undefined"
      :aria-activedescendant="
        slashState.visible
          ? `${slashListId}-${slashState.activeIndex}`
          : undefined
      "
      @input="handleInput"
      @keydown="handleKeydown"
      @keyup="handleKeyup"
      @paste="handlePaste"
      @click="detectSlashTrigger"
      @blur="hideSlashPopover"
      @compositionstart="hideSlashPopover"
    ></textarea>

    <Teleport to="body">
      <div
        v-if="slashState.visible"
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
</style>
