<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ChevronRight, Loader2 } from "lucide-vue-next";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { NativeToolPreview } from "@/shared/runtime/chat-generation";
import { countToolNames, formatToolSummary } from "@/shared/chat/tool-summary";
import { useToolDisclosure } from "../../composables/ui/useMessageReadingState";

const props = defineProps<{
  message: ChatMessageNode;
  preview: NativeToolPreview;
}>();
const collapsed = useToolDisclosure(() => props.message);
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
  if (call.length > text.length) {
    const tail = call.pathBased
      ? text
      : text.replace(/\\(?:[nrt"\\/]|u[\da-fA-F]{4})/g, (escape) =>
          JSON.parse('"' + escape + '"')
        );
    return "…" + tail;
  }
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
const body = ref<HTMLElement>();
let follow = true;
function trackScroll() {
  const el = body.value;
  if (el) follow = el.scrollHeight - el.scrollTop - el.clientHeight < 12;
}
watch(
  [body, () => props.preview],
  ([el], [previous]) => {
    if (!el) return;
    if (!previous) follow = true;
    if (follow) el.scrollTop = el.scrollHeight;
  },
  { flush: "post" }
);
</script>

<template>
  <div class="native-progress">
    <button
      type="button"
      class="native-summary"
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
    <div
      v-if="!collapsed"
      ref="body"
      class="native-arguments"
      @scroll.passive="trackScroll"
    >
      <template v-for="call in preview.calls" :key="call.index">
        <strong v-if="preview.calls.length > 1">{{
          call.name || "工具调用"
        }}</strong>
        <pre>{{ previewText(call) }}</pre>
      </template>
    </div>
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
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--text-color-light);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.4;
  cursor: pointer;
}
.native-summary:hover,
.native-summary:focus-visible {
  color: var(--text-color);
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
  padding: 6px 10px;
  max-height: min(240px, 32vh);
  overflow: auto;
  border-inline-start: 2px solid var(--border-color);
  color: var(--text-color);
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
.native-arguments pre + strong {
  display: block;
  margin-top: 8px;
}
</style>
