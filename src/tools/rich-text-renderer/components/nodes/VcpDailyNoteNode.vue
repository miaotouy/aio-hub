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

<template>
  <section
    class="vcp-daily-note-container"
    :aria-label="isUpdate ? '更新日记' : '日记'"
  >
    <div class="diary-header">
      <button
        type="button"
        class="vcp-daily-note-header inline-summary"
        :aria-expanded="!isCollapsed"
        @click="toggle"
      >
        <ChevronRight class="summary-chevron" :size="16" aria-hidden="true" />
        <NotebookPen v-if="isUpdate" :size="16" aria-hidden="true" />
        <BookOpen v-else :size="16" aria-hidden="true" />
        <span class="diary-title">{{ displayTitle }}</span>
        <span
          v-if="!closed"
          class="diary-status"
          :class="{ interrupted: !isGenerating }"
        >
          <Loader2
            v-if="isGenerating"
            class="spinning"
            :size="12"
            aria-hidden="true"
          />
          {{ isGenerating ? "生成中" : "内容生成中断" }}
        </span>
      </button>
      <time v-if="note?.date" class="diary-date">{{ note.date }}</time>
      <slot name="actions" />
    </div>
    <div
      ref="body"
      v-show="!isCollapsed"
      class="vcp-daily-note-content"
      :class="{ 'capture-expanded': forcedCollapse === false }"
      @scroll.passive="rememberScroll"
    >
      <div v-if="note?.author || note?.folder" class="diary-meta">
        <span v-if="note.author" class="diary-author">{{ note.author }}</span>
        <span v-if="note.folder" class="diary-folder"
          ><Folder :size="13" aria-hidden="true" />{{ note.folder }}</span
        >
      </div>
      <div v-if="isUpdate" class="diary-comparison">
        <section class="diary-before" aria-label="原文">
          <div class="diary-side-label">原文</div>
          <AstNodeRenderer
            :nodes="beforeNodes"
            :disclosure-path="`${disclosurePath ?? nodeId}/before`"
            :enable-enter-animation="false"
            :generation-meta="generationMeta"
          />
          <span v-if="!note?.target" class="diary-empty">{{
            closed ? "原文为空" : "等待原文"
          }}</span>
        </section>
        <section class="diary-after" aria-label="替换为">
          <div class="diary-side-label">替换为</div>
          <AstNodeRenderer
            :nodes="afterNodes"
            :disclosure-path="`${disclosurePath ?? nodeId}/after`"
            :enable-enter-animation="false"
            :generation-meta="generationMeta"
          />
          <span v-if="!note?.replace" class="diary-empty">{{
            closed
              ? note?.replace === ""
                ? "删除这段内容"
                : "替换内容缺失"
              : "等待替换内容"
          }}</span>
        </section>
      </div>
      <div v-else class="diary-body">
        <slot>
          <AstNodeRenderer
            :nodes="bodyNodes"
            :disclosure-path="`${disclosurePath ?? nodeId}/body`"
            :enable-enter-animation="false"
            :generation-meta="generationMeta"
          />
          <span v-if="!note?.content" class="diary-empty">{{
            closed ? "正文为空" : "等待正文"
          }}</span>
        </slot>
      </div>
      <div v-if="note?.tag" class="diary-tags">
        <Tags :size="13" aria-hidden="true" />{{ note.tag }}
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useVcpDisclosure } from "../../composables/useVcpDisclosure";
import {
  resolveToolDisplay,
  type ToolDisplayContext,
} from "@/shared/chat/tool-display";
import { computed, inject, useId } from "vue";
import {
  BookOpen,
  NotebookPen,
  Folder,
  Tags,
  Loader2,
  ChevronRight,
} from "lucide-vue-next";
import {
  RICH_TEXT_CONTEXT_KEY,
  type AstNode,
  type DailyNoteDisplay,
  type RichTextContext,
} from "@/shared/rich-text/types";
import { CustomParser } from "../../core/CustomParser";
import AstNodeRenderer from "../AstNodeRenderer";

const props = defineProps<{
  nodeId?: string;
  closed: boolean;
  note?: DailyNoteDisplay;
  isPending?: boolean;
  toolDisplay?: ToolDisplayContext;
  disclosurePath?: string;
  generationMeta?: Record<string, unknown>;
}>();

const context = inject<RichTextContext>(RICH_TEXT_CONTEXT_KEY);
const isUpdate = computed(() => props.note?.command === "update");
const displayTitle = computed(() => {
  if (!isUpdate.value) return props.note?.title || "日记";
  const name = props.note?.title || props.note?.folder || props.note?.author;
  return name ? `更新日记 · ${name}` : "更新日记";
});
const isGenerating = computed(
  () =>
    !props.closed && (props.isPending || context?.isStreaming?.value !== false)
);
const defaultCollapsed = computed(() => {
  const display = props.toolDisplay ?? context?.toolDisplay?.value;
  return (
    !!display &&
    resolveToolDisplay(display, {
      kind: "record",
      toolId: "vcp:DailyNote",
      methodName: props.note?.command ?? "create",
      writing: isGenerating.value,
      failed: !props.closed && !isGenerating.value,
    }).collapsed
  );
});
const {
  collapsed: isCollapsed,
  forcedCollapse,
  toggle,
  body,
  rememberScroll,
} = useVcpDisclosure(
  () => props.nodeId,
  () => props.disclosurePath,
  () => "record",
  () => defaultCollapsed.value,
  () => isGenerating.value
);
const localId = useId();
function parseBody(content: string, side: string): AstNode[] {
  const nodes = new CustomParser(new Set(), [], false, false).parse(content);
  const assignIds = (items: AstNode[], prefix: string) =>
    items.forEach((node, index) => {
      node.id = `${prefix}:${index}:${node.type}`;
      if (node.children) assignIds(node.children, node.id);
    });
  assignIds(nodes, `${props.nodeId || localId}:${side}`);
  return nodes;
}
const bodyNodes = computed(() => parseBody(props.note?.content ?? "", "body"));
const beforeNodes = computed(() =>
  parseBody(props.note?.target ?? "", "before")
);
const afterNodes = computed(() =>
  parseBody(props.note?.replace ?? "", "after")
);
</script>

<style scoped src="./inlineDisclosure.css"></style>
<style scoped>
.vcp-daily-note-container {
  min-width: 0;
  margin-block: 10px;
  border: var(--border-width) solid var(--border-color);

  border-radius: 8px;
  background: var(--card-bg);
  color: var(--text-color);
  backdrop-filter: blur(var(--ui-blur));
  container-type: inline-size;

  overflow: hidden;
}
.diary-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;

  background: color-mix(in srgb, var(--primary-color) 7%, transparent);
}
.vcp-daily-note-header {
  flex: 1;
  flex-wrap: wrap;
  color: var(--text-color);
}
.diary-title {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.vcp-daily-note-header > svg:not(.summary-chevron) {
  color: var(--primary-color);
}
.diary-date,
.diary-meta,
.diary-tags,
.diary-empty {
  color: var(--text-color-light);
  font-size: 0.85em;
}
.diary-date {
  flex: none;
  font-variant-numeric: tabular-nums;
}
.diary-status,
.diary-folder,
.diary-tags {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.diary-status {
  color: var(--primary-color);
  font-size: 0.85em;
}
.diary-status.interrupted {
  color: var(--el-color-warning);
}
.vcp-daily-note-content {
  max-height: 600px;
  overflow-y: auto;
  border-block-start: var(--border-width) solid var(--border-color);
  padding: 12px 16px;
  overflow-wrap: anywhere;
}
.vcp-daily-note-content.capture-expanded {
  max-height: none;
}
.diary-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 14px;
  margin-block-end: 10px;
}
.diary-author {
  font-weight: 500;
  color: var(--text-color);
}
.diary-body,
.diary-before,
.diary-after {
  min-width: 0;
  line-height: 1.7;
}
.diary-comparison {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 20em), 1fr));
  gap: 12px;
}
.diary-before,
.diary-after {
  padding: 10px 12px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  background: color-mix(in srgb, var(--text-color) 4%, transparent);
}
.diary-after {
  border-color: color-mix(
    in srgb,
    var(--primary-color) 28%,
    var(--border-color)
  );
  background: color-mix(in srgb, var(--primary-color) 8%, transparent);
}
.diary-side-label {
  margin-block-end: 8px;
  font-size: 0.8em;
  font-weight: 500;
  color: var(--text-color-light);
}
.diary-after .diary-side-label {
  color: var(--primary-color);
}
.diary-tags {
  margin-block-start: 12px;
  white-space: pre-wrap;
}
.diary-folder > svg,
.diary-tags > svg {
  flex: none;
}
.vcp-daily-note-content :deep(.markdown-paragraph:first-child) {
  margin-block-start: 0;
}
.vcp-daily-note-content :deep(.markdown-paragraph:last-child) {
  margin-block-end: 0;
}
@container (max-width: 480px) {
  .diary-header {
    flex-wrap: wrap;
  }
}
</style>
