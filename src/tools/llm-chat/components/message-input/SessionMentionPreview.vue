<script setup lang="ts">
// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { computed, ref, watch } from "vue";
import { backendSessionsClient } from "@/services/backend-sessions-client";
import { getBranchExportPath } from "@/shared/chat/export-content";
import type { ChatSessionDetail } from "@/shared/chat/session";
import {
  displayMentionText,
  type SessionMention,
} from "@/shared/chat/session-mentions";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { formatRelativeTime } from "@/utils/time";
import { createModuleLogger } from "@/utils/logger";
import { useChatClock } from "../../composables/ui/useChatClock";
import { useLlmChatStore } from "../../stores/llmChatStore";
import type { MentionAnchor } from "./sessionMentionEditor";

const props = defineProps<{
  target: MentionAnchor;
  mention: SessionMention;
  disabled?: boolean;
}>();
const emit = defineEmits<{
  (e: "enter"): void;
  (e: "leave"): void;
  (e: "close"): void;
  (e: "pin", leafId?: string): void;
  (e: "remove"): void;
  (e: "invalid", key: string, invalid: boolean): void;
}>();

const store = useLlmChatStore();
const logger = createModuleLogger("SessionMentionPreview");
const now = useChatClock();
const detail = ref<ChatSessionDetail | null>(null);
const leaf = ref<string>();
const busy = ref(true);
const error = ref("");
const chosen = computed(
  () => props.mention.pinnedLeafId ?? props.mention.leafId ?? ""
);

watch(
  () => [props.target.key, props.mention] as const,
  async ([key, mention], _old, onCleanup) => {
    let current = true;
    onCleanup(() => {
      current = false;
    });
    busy.value = true;
    error.value = "";
    leaf.value = undefined;
    if (detail.value?.id !== mention.sessionId) detail.value = null;
    try {
      const loaded =
        (await backendSessionsClient.get(mention.sessionId))?.detail ?? null;
      if (!current) return;
      detail.value = loaded;
      const bindings = await store.resolveSessionMentions({ [key]: mention });
      if (!current) return;
      const resolved = bindings[key]?.pinnedLeafId ?? bindings[key]?.leafId;
      if (!loaded || !resolved || !loaded.nodes[resolved]) {
        error.value = "引用分支已失效";
        emit("invalid", key, true);
      } else {
        leaf.value = resolved;
        emit("invalid", key, false);
      }
    } catch (cause) {
      if (!current) return;
      if (
        cause &&
        typeof cause === "object" &&
        "code" in cause &&
        cause.code === "SESSION_MENTION_UNAVAILABLE"
      ) {
        error.value = cause instanceof Error ? cause.message : "引用分支已失效";
        emit("invalid", key, true);
      } else {
        logger.warn("加载引用预览失败", cause);
        error.value = "预览加载失败";
      }
    } finally {
      if (current) busy.value = false;
    }
  },
  { immediate: true }
);

function snippet(node: ChatMessageNode, max: number) {
  const text = displayMentionText(
    node.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join(" "),
    node.metadata?.sessionMentions
  )
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > max) return text.slice(0, max) + "…";
  return text;
}

const preview = computed(() => {
  if (!detail.value || !leaf.value) return [];
  const rows: { id: string; role: string; text: string }[] = [];
  for (const node of getBranchExportPath(detail.value, leaf.value).reverse()) {
    if (node.role !== "user" && node.role !== "assistant") continue;
    const text = snippet(node, 200);
    if (!text) continue;
    rows.unshift({ id: node.id, role: node.role, text });
    if (rows.length === 3) break;
  }
  return rows;
});

const branches = computed(() => {
  const source = detail.value;
  if (!source) return [];
  return Object.values(source.nodes)
    .filter(
      (node) =>
        node.id !== source.rootNodeId &&
        (node.childrenIds.length === 0 ||
          node.id === chosen.value ||
          node.id === leaf.value)
    )
    .sort((a, b) => (b.timestamp ?? "").localeCompare(a.timestamp ?? ""))
    .map((node) => ({
      id: node.id,
      label: [
        snippet(node, 64) ||
          (node.role === "assistant" ? "助手消息" : "用户消息"),
        node.timestamp ? formatRelativeTime(node.timestamp, now.value) : "",
      ]
        .filter(Boolean)
        .join(" · "),
    }));
});
</script>

<template>
  <el-popover
    :visible="true"
    virtual-triggering
    :virtual-ref="target.anchor"
    placement="top"
    :popper-options="{
      modifiers: [
        {
          name: 'preventOverflow',
          options: { altAxis: true, tether: false, padding: 6 },
        },
      ],
    }"
    :width="340"
  >
    <section
      class="mention-preview"
      :role="target.interactive ? 'dialog' : undefined"
      :aria-label="mention.label"
      @pointerenter="emit('enter')"
      @pointerleave="emit('leave')"
      @keydown.esc.stop.prevent="emit('close')"
    >
      <header>
        <strong>{{ mention.label }}</strong>
        <span v-if="!target.interactive">
          {{ chosen ? "已固定分支" : "跟随阅读位置" }}
        </span>
      </header>
      <label v-if="target.interactive && detail && !disabled">
        引用分支
        <select
          :value="chosen"
          @change="
            emit('pin', ($event.target as HTMLSelectElement).value || undefined)
          "
        >
          <option value="">跟随阅读位置</option>
          <option
            v-if="chosen && !detail.nodes[chosen]"
            :value="chosen"
            disabled
          >
            原分支已失效
          </option>
          <option
            v-for="branch in branches"
            :key="branch.id"
            :value="branch.id"
          >
            {{ branch.label }}
          </option>
        </select>
      </label>
      <div v-if="busy" class="mention-preview-status" role="status">
        正在读取预览…
      </div>
      <div v-else-if="error" class="mention-preview-status" role="status">
        {{ error }}
      </div>
      <div v-else-if="!preview.length" class="mention-preview-status">
        此分支暂无消息
      </div>
      <ul v-else>
        <li v-for="row in preview" :key="row.id">
          <span>{{ row.role === "user" ? "用户" : "助手" }}</span>
          <p>{{ row.text }}</p>
        </li>
      </ul>
      <footer v-if="target.interactive">
        <el-button v-if="!disabled" size="small" text @click="emit('remove')"
          >移除引用</el-button
        >
        <el-button size="small" text @click="emit('close')">关闭</el-button>
      </footer>
    </section>
  </el-popover>
</template>

<style scoped>
.mention-preview {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  overflow: auto;
  max-height: min(420px, calc(100vh - 44px));
  overflow-wrap: anywhere;
  gap: 8px;
  color: var(--text-color);
}
.mention-preview header,
.mention-preview footer {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.mention-preview header span,
.mention-preview-status,
.mention-preview li span {
  color: var(--text-color-secondary);
  font-size: 12px;
}
.mention-preview label {
  display: grid;
  gap: 4px;
}
.mention-preview select {
  color: var(--text-color);
  background: var(--input-bg);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 4px;
  min-width: 0;
}
.mention-preview ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
.mention-preview li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px;
  border-top: 1px solid var(--border-color);
  padding: 6px 0;
}
.mention-preview p {
  margin: 0;
  overflow-wrap: anywhere;
}
.mention-preview footer {
  justify-content: flex-end;
}
</style>
