<script setup lang="ts">
import { computed } from "vue";
import { useClipboard } from "@vueuse/core";
import { ChevronRight, Loader2, Copy } from "lucide-vue-next";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { NativeToolPreview } from "@/shared/runtime/chat-generation";
import { countToolNames, formatToolSummary } from "@/shared/chat/tool-summary";
import {
  nativeRecordKind,
  resolveToolDisplay,
  type ToolDisplayContext,
} from "@/shared/chat/tool-display";
import { useToolDisclosure } from "../../composables/ui/useMessageReadingState";

const props = defineProps<{
  message: ChatMessageNode;
  preview: NativeToolPreview;
  toolDisplay?: ToolDisplayContext;
}>();
const { copy } = useClipboard();
const calls = computed(() =>
  props.preview.calls.map((call) => ({
    ...call,
    key: `call:${call.index}`,
    // A record's public card has its own choice. Its raw arguments are diagnostic.
    folded:
      !!nativeRecordKind(call.toolId, call.methodName) ||
      resolveToolDisplay(props.toolDisplay, {
        kind: "tool",
        toolId: call.toolId,
        methodName: call.methodName,
      }).collapsed,
  }))
);
const { collapsed, callCollapsed, choose, restore, remember } =
  useToolDisclosure(
    () => props.message,
    () => calls.value.every((call) => call.folded)
  );
function toggleCall(call: (typeof calls.value)[number]) {
  const open = callCollapsed(call.key, call.folded);
  choose(call.key, open);
  if (nativeRecordKind(call.toolId, call.methodName))
    choose(`raw:${call.key}`, open);
}
const summary = computed(() =>
  formatToolSummary(
    countToolNames(props.preview.calls.map((call) => call.name || "工具调用"))
  )
);
const length = computed(() =>
  props.preview.calls.reduce((sum, call) => sum + call.length, 0)
);
// Decode complete values and an unfinished last string for display only.
// Keep unsupported fragments verbatim; execution never reads this text.
function previewText(call: NativeToolPreview["calls"][number]) {
  const { text } = call;
  if (!text) return "等待参数…";
  if (call.pathBased || !text.trimStart().startsWith("{")) return text;
  try {
    const fields = JSON.parse(
      text.trimEnd().endsWith("}") ? text : text + '"}'
    );
    return (
      Object.entries(fields)
        .map(([key, value]) => {
          const display =
            typeof value === "string" ? value : JSON.stringify(value);
          return `${key}: ${display}`;
        })
        .join("\n") || text
    );
  } catch {
    return text;
  }
}
</script>

<template>
  <div
    class="native-progress chat-message-tool"
    data-kind="native-progress"
    data-tool-status="generating"
    :data-state="collapsed ? 'collapsed' : 'expanded'"
  >
    <button
      type="button"
      class="native-summary chat-message-tool-header chat-message-tool-toggle"
      data-action="toggle-call"
      :aria-expanded="!collapsed"
      @click="collapsed = !collapsed"
    >
      <Loader2 class="animate-spin" :size="13" aria-hidden="true" />
      <span class="native-name" :title="summary">{{ summary }}</span>
      <span class="native-status"
        >正在生成参数<span v-if="length">
          · {{ length.toLocaleString() }} 字符</span
        ></span
      >
      <ChevronRight class="chevron" :size="13" aria-hidden="true" />
    </button>
    <template v-if="!collapsed">
      <div v-for="call in calls" :key="call.key" class="chat-message-tool-call">
        <div class="argument-heading chat-message-tool-args-header">
          <button
            v-if="calls.length > 1"
            class="chat-message-tool-toggle"
            data-action="toggle-arguments"
            type="button"
            :aria-expanded="!callCollapsed(call.key, call.folded)"
            @click="toggleCall(call)"
          >
            <ChevronRight class="chevron" :size="13" aria-hidden="true" />
            {{ call.name || "工具调用" }}
          </button>
          <strong v-else>{{ call.name || "工具调用" }}</strong>
          <button
            type="button"
            class="chat-message-tool-button"
            data-action="copy-arguments"
            title="复制原始参数"
            aria-label="复制原始参数"
            :disabled="!call.text"
            @click="copy(call.text)"
          >
            <Copy :size="13" aria-hidden="true" />
          </button>
        </div>
        <div
          v-if="calls.length === 1 || !callCollapsed(call.key, call.folded)"
          class="native-arguments chat-message-tool-args"
          tabindex="0"
          @vue:mounted="restore(call.key, $event.el, true)"
          @vue:updated="restore(call.key, $event.el, true)"
          @scroll.passive="remember(call.key, $event.target as HTMLElement)"
        >
          <pre>{{ previewText(call) }}</pre>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.native-progress {
  min-width: 0;
}
.native-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-height: 24px;
  padding: var(--chat-message-tool-toggle-padding, 2px 0);
  border: var(--chat-message-tool-toggle-border, 0);
  background: var(--chat-message-tool-toggle-bg, transparent);
  color: var(--chat-message-tool-toggle-color, var(--text-color-light));
  font: inherit;
  font-size: 12.5px;
  line-height: 1.4;
  cursor: pointer;
}
.native-summary:hover,
.native-summary:focus-visible {
  color: var(--chat-message-tool-toggle-hover-color, var(--text-color));
}
.native-summary svg {
  flex: none;
}
.native-summary .animate-spin {
  color: var(--primary-color);
  animation: generating 1.2s linear infinite;
}
@keyframes generating {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .native-summary .animate-spin {
    animation: none;
  }
}
.native-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.native-status {
  flex-shrink: 0;
  font-size: 0.92em;
  font-variant-numeric: tabular-nums;
}
[aria-expanded="true"] .chevron {
  transform: rotate(90deg);
}
.native-arguments {
  margin: 4px 0 6px;
  padding: var(--chat-message-tool-args-padding, 6px 10px);
  max-height: min(240px, 32vh);
  overflow: auto;
  overscroll-behavior: contain;
  user-select: text;
  border-inline-start: var(
    --chat-message-tool-args-rail,
    2px solid var(--border-color)
  );
  background: var(--chat-message-tool-args-bg, transparent);
  color: var(--chat-message-tool-args-color, var(--text-color));
  font-size: 12px;
  line-height: 1.55;
}
.native-arguments pre {
  margin: 0;
  padding: 0;
  color: inherit;
  background: transparent;
  border: 0;
  font-size: inherit;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: var(--font-family-mono, monospace);
}
.argument-heading {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-wrap: anywhere;
}
.argument-heading button {
  display: flex;
  align-items: center;
  gap: 4px;
  font: inherit;
  font-size: 12px;
  padding: 4px;
  border: 0;
  background: transparent;
  cursor: pointer;
  color: var(--text-color-light);
}
.argument-heading button:hover {
  color: var(--primary-color);
}
</style>
