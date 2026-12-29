<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import {
  Check,
  ClipboardList,
  FileText,
  LoaderCircle,
  Shield,
  Wrench,
} from "lucide-vue-next";
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
import type { ExternalAgentEvent } from "@/shared/runtime/external-agents";

defineProps<{
  kind: ExternalAgentEvent["kind"];
  label: string;
  text: string;
  time?: string;
  datetime?: string;
  streaming?: boolean;
}>();

const detailIcons = { tool: Wrench, plan: ClipboardList, files: FileText };
</script>

<template>
  <article class="timeline-event" :class="`event-${kind}`">
    <details
      v-if="(kind === 'tool' || kind === 'plan' || kind === 'files') && text"
    >
      <summary>
        <component :is="detailIcons[kind]" :size="14" aria-hidden="true" />
        <span class="event-summary"
          ><strong>{{ label }}</strong> {{ text }}</span
        >
        <time v-if="time" :datetime="datetime">{{ time }}</time>
      </summary>
      <div class="event-text event-detail">{{ text }}</div>
    </details>
    <template v-else>
      <header>
        <LoaderCircle
          v-if="streaming"
          :size="14"
          class="stream-indicator"
          aria-hidden="true"
        />
        <Check v-else-if="kind === 'end'" :size="14" aria-hidden="true" />
        <Shield v-else-if="kind === 'approval'" :size="14" aria-hidden="true" />
        <strong>{{ label }}</strong>
        <time v-if="time" :datetime="datetime">{{ time }}</time>
      </header>
      <RichTextRenderer
        v-if="kind === 'assistant' && text"
        class="assistant-content"
        :content="text"
        :is-streaming="streaming"
        :enable-enter-animation="false"
        :enable-cdn-localizer="false"
        :default-code-block-expanded="true"
        :vcp-fuzzy-mode-enabled="false"
      />
      <div v-else-if="text" class="event-text">{{ text }}</div>
    </template>
  </article>
</template>

<style scoped>
.timeline-event {
  min-width: 0;
  padding: 5px 9px;
  border-radius: 7px;
  font-size: 14px;
}
header,
summary {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
  color: var(--text-color-secondary);
  font-size: 12px;
}
header svg,
summary svg {
  flex: none;
  align-self: center;
}
time {
  flex: none;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.event-user {
  width: fit-content;
  max-width: min(88%, 66ch);
  min-width: 0;
  box-sizing: border-box;
  margin-inline-start: auto;
  padding: 8px 12px;
  border-end-end-radius: 3px;
  background: color-mix(in srgb, var(--primary-color) 11%, var(--card-bg));
}
.event-user header {
  justify-content: space-between;
  gap: 12px;
}
.event-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin-top: 4px;
  line-height: 1.55;
}
.assistant-content {
  margin-top: 4px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.assistant-content :deep(.markdown-table th),
.assistant-content :deep(.markdown-table td) {
  padding: 5px 9px;
}
.assistant-content :deep(h2) {
  margin-block: 9px 6px;
  font-size: 1.24em;
}
summary {
  list-style: none;
  align-items: center;
  cursor: pointer;
  padding: 6px 7px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--text-color) 4%, transparent);
}
summary::-webkit-details-marker {
  display: none;
}
summary::before {
  content: "";
  width: 5px;
  height: 5px;
  flex: none;
  border-inline-end: 1px solid currentColor;
  border-block-end: 1px solid currentColor;
  transform: rotate(-45deg);
}
details[open] summary::before {
  transform: rotate(45deg);
}
summary:hover {
  background: var(--hover-bg);
}
summary:focus-visible {
  outline: 2px solid var(--primary-color);
}
.event-tool,
.event-plan,
.event-files {
  padding-block: 0;
}
.event-summary {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.event-summary strong {
  margin-inline-end: 5px;
  color: var(--text-color);
}
.event-detail {
  max-height: 20rem;
  overflow: auto;
  margin: 4px 0 8px 19px;
  padding: 8px 10px;
  border-inline-start: 1px solid var(--border-color);
  background: var(--container-bg);
}
.event-tool .event-detail,
.event-files .event-detail {
  font-family: var(--font-family-mono, monospace);
  font-size: 12px;
}
.event-start,
.event-end,
.event-cancel,
.event-error {
  font-size: 12px;
}
.event-error header {
  color: var(--danger-color);
}
.stream-indicator {
  animation: workbench-spin 1.2s linear infinite;
}
@keyframes workbench-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .stream-indicator {
    animation: none;
  }
}
</style>
