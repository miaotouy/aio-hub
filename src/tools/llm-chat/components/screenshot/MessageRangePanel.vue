<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<template>
  <section class="message-picker" :class="{ compact }">
    <div class="picker-heading">
      <strong>{{ pipeline ? "消息角色" : "消息范围" }}</strong>
      <span v-if="!pipeline" class="count" aria-live="polite"
        >已选 <b>{{ selectedCount }}</b> / {{ candidates.length }} 条</span
      >
      <span v-else class="count">范围由上下文管道决定</span>
      <button class="action" type="button" @click="selectAll">全选</button>
      <button
        v-if="!pipeline"
        class="action"
        type="button"
        @click="picked = new Set()"
      >
        清空
      </button>
    </div>
    <div class="filters" role="group" aria-label="消息角色">
      <button
        v-for="role in visibleRoles"
        :key="role"
        type="button"
        class="role"
        :class="{ unused: !pipeline && !counts[role] }"
        :aria-pressed="roles.includes(role)"
        @click="toggleRole(role)"
      >
        <Check v-if="roles.includes(role)" :size="13" />
        {{ labels[role] }}
        <span v-if="!pipeline">{{ counts[role] }}</span>
      </button>
    </div>
    <template v-if="!pipeline">
      <div v-if="candidates.length" class="interval">
        <el-input-number
          size="small"
          aria-label="起始消息"
          :model-value="range[0] || null"
          :min="1"
          :max="range[1] || candidates.length"
          :precision="0"
          controls-position="right"
          @change="(v) => v && setRange([v, range[1] || v])"
        />
        <el-slider
          v-if="candidates.length > 1"
          :model-value="range[0] ? range : [1, 1]"
          range
          :min="1"
          :max="candidates.length"
          :class="{ empty: !selectedCount }"
          @update:model-value="previewRange"
          @change="setRange"
        />
        <span v-else class="single">至</span>
        <el-input-number
          size="small"
          aria-label="结束消息"
          :model-value="range[1] || null"
          :min="range[0] || 1"
          :max="candidates.length"
          :precision="0"
          controls-position="right"
          @change="(v) => v && setRange([range[0] || v, v])"
        />
      </div>
      <div v-else class="empty-state">当前筛选下没有消息</div>
      <div class="shortcuts">
        <button
          class="action"
          type="button"
          @click="roles = [...EXPORT_MESSAGE_ROLES]"
        >
          全部角色
        </button>
        <button
          v-for="role in quickRoles"
          :key="role"
          class="action"
          type="button"
          @click="roles = [role]"
        >
          仅{{ labels[role] }}
        </button>
        <button
          class="action expand"
          type="button"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          逐条选择<span v-if="skipped">· 跳过 {{ skipped }} 条</span>
          <ChevronDown :size="14" :class="{ open: expanded }" />
        </button>
      </div>
      <div v-if="expanded" class="details">
        <div class="search-row">
          <el-input
            v-model="search"
            clearable
            size="small"
            :prefix-icon="Search"
            placeholder="搜索消息或工具名"
          />
          <button
            v-if="skipped"
            class="action"
            type="button"
            @click="selection.fillRange"
          >
            补齐区间
          </button>
        </div>
        <div v-if="!matches.length" class="empty-state">没有匹配的消息</div>
        <div v-else v-bind="containerProps" class="messages">
          <div v-bind="wrapperProps">
            <label
              v-for="{ data } in list"
              :key="data.message.id"
              class="message"
              :class="{ checked: isChecked(data.message.id) }"
              :title="summary(data.message).slice(0, 500)"
            >
              <input
                type="checkbox"
                :checked="isChecked(data.message.id)"
                @change="selection.toggle(data.message.id)"
              />
              <span class="number">{{ data.number }}</span>
              <span class="author">{{ labels[data.message.role] }}</span>
              <span class="excerpt">{{ summary(data.message) }}</span>
            </label>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch, nextTick } from "vue";
import { useVirtualList } from "@vueuse/core";
import { ElInput, ElInputNumber, ElSlider } from "element-plus";
import { Check, ChevronDown, Search } from "lucide-vue-next";
import { getMessageText, getMessageReasoning } from "@/shared/chat/content";
import { toolCalls } from "@/shared/chat/message-steps";
import { EXPORT_MESSAGE_ROLES } from "@/shared/chat/export-roles";
import type { MessageRole } from "@/shared/chat/types/common";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { MessageSelection } from "./useMessageSelection";

const props = defineProps<{
  selection: MessageSelection;
  compact?: boolean;
  pipeline?: boolean;
  bodyOnly?: boolean;
}>();
const { messages, roles, candidates, selected, picked } = props.selection;
const labels = {
  user: "用户",
  assistant: "助手",
  tool: "工具",
  system: "系统",
};
const quickRoles = ["user", "assistant"] as const;
const visibleRoles = computed(() =>
  props.bodyOnly ? quickRoles : EXPORT_MESSAGE_ROLES
);
const counts = computed(() => {
  const result = { user: 0, assistant: 0, system: 0, tool: 0 };
  for (const m of messages.value) result[m.role]++;
  return result;
});
function toggleRole(role: MessageRole) {
  roles.value = roles.value.includes(role)
    ? roles.value.filter((r) => r !== role)
    : [...roles.value, role];
}
function selectAll() {
  if (props.pipeline || !candidates.value.length)
    roles.value = [...EXPORT_MESSAGE_ROLES];
  if (!props.pipeline) picked.value = undefined;
}
// 拖动时给滑块回传实时值，松手后再触发后台导出预览或长图排版。
const draft = ref<[number, number]>();
const range = computed(() => draft.value ?? props.selection.range.value);
const draftIds = computed(
  () => draft.value && props.selection.rangeIds(draft.value)
);
const selectedCount = computed(
  () => draftIds.value?.size ?? selected.value.length
);
function isChecked(id: string) {
  return (draftIds.value ?? picked.value)?.has(id) ?? true;
}
function followHandle([start, end]: number[]) {
  if (!expanded.value || search.value.trim()) return;
  const [previousStart, previousEnd] = range.value;
  if (start !== previousStart) scrollTo(Math.max(0, start - 2));
  else if (end !== previousEnd) scrollTo(Math.max(0, end - 5));
}
function previewRange(value: number | number[]) {
  if (!Array.isArray(value)) return;
  followHandle(value);
  draft.value = [value[0], value[1]];
}
function setRange(value: number | number[]) {
  if (!Array.isArray(value)) return;
  followHandle(value);
  draft.value = undefined;
  props.selection.selectRange(value);
}
watch(candidates, () => {
  draft.value = undefined;
});
const skipped = computed(() =>
  selectedCount.value
    ? range.value[1] - range.value[0] + 1 - selectedCount.value
    : 0
);
const expanded = ref(false);
const search = ref("");
function summary(m: ChatMessageNode) {
  const names = (m.metadata?.toolCallsRequested ?? toolCalls(m))
    .map((call) => call.toolName)
    .join("、");
  const content =
    getMessageText(m).trim() ||
    m.attachments?.map((a) => a.name).join("、") ||
    (getMessageReasoning(m) ? "思考内容" : m.metadata?.error);
  return (
    [names, content].filter(Boolean).join(" · ") ||
    (m.role === "tool" ? "工具结果" : "空消息")
  );
}
const matches = computed(() => {
  if (!expanded.value) return [];
  const term = search.value.trim().toLowerCase();
  const rows = candidates.value.map((message, index) => ({
    message,
    number: index + 1,
  }));
  return term
    ? rows.filter((row) => summary(row.message).toLowerCase().includes(term))
    : rows;
});
const { list, containerProps, wrapperProps, scrollTo } = useVirtualList(
  matches,
  { itemHeight: 32, overscan: 6 }
);
watch([expanded, candidates, search], async () => {
  if (!expanded.value) return;
  await nextTick();
  scrollTo(search.value ? 0 : Math.max(0, range.value[0] - 2));
});
</script>

<style scoped>
.message-picker {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: center;
  gap: 8px 24px;
  flex-shrink: 0;
  padding: 12px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  background: var(--card-bg);
  font-size: 13px;
  color: var(--text-color);
}
.message-picker.compact {
  padding: 12px 0;
  margin-bottom: 12px;
  background: transparent;
  border-inline: 0;
  border-radius: 0;
}
.picker-heading,
.search-row,
.filters,
.interval,
.shortcuts,
.action,
.role,
.message {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.picker-heading strong {
  font-weight: 600;
}
.count,
.number,
.empty-state {
  color: var(--text-color-light);
  font-size: 12px;
}
.count {
  margin-right: auto;
  font-variant-numeric: tabular-nums;
}
.count b {
  color: var(--primary-color);
}
button {
  background: transparent;
  border: 0;
  cursor: pointer;
  color: inherit;
  font: inherit;
  padding: 0;
}
.action {
  font-size: 12px;
  white-space: nowrap;
  gap: 4px;
  padding: 3px;
  border-radius: 4px;
}
.action:hover,
.role:hover,
.message:hover {
  background: color-mix(in srgb, var(--primary-color) 8%, transparent);
}
.filters {
  gap: 6px;
}
.role {
  justify-content: center;
  flex: 1;
  gap: 4px;
  font-size: 12px;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  height: 28px;
  white-space: nowrap;
}
.role.unused {
  opacity: 0.6;
}
.shortcuts {
  flex-wrap: wrap;
  gap: 4px;
}
.role span {
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}
.role[aria-pressed="true"] {
  color: var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 9%, transparent);
  border-color: color-mix(in srgb, var(--primary-color) 35%, transparent);
}
.interval {
  gap: 18px;
}
.interval :deep(.el-input-number) {
  width: 78px;
  flex-shrink: 0;
}
.interval :deep(.el-slider) {
  flex: 1;
  min-width: 0;
  height: 28px;
}
.empty {
  opacity: 0.4;
}
.single {
  text-align: center;
  flex: 1;
  color: var(--text-color-light);
}
.expand {
  margin-left: auto;
  color: var(--primary-color);
}
.open {
  transform: rotate(180deg);
}
.details {
  grid-column: 1/-1;
  min-width: 0;
}
.messages {
  max-height: 192px;
  margin-top: 6px;
}
.message {
  height: 32px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  padding: 0 6px;
}
.message.checked {
  background: color-mix(in srgb, var(--primary-color) 6%, transparent);
}
.message input {
  accent-color: var(--primary-color);
  cursor: pointer;
  margin: 0;
}
.number {
  min-width: 2ch;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.author {
  flex-shrink: 0;
  font-weight: 500;
}
.excerpt {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.empty-state {
  padding-block: 6px;
}
</style>
