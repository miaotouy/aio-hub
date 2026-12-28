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
  <!-- 纯占位符锚点 -->
  <div
    v-if="isPurePlaceholder"
    class="message-card"
    :class="[
      compact
        ? 'message-card-compact placeholder-card-compact'
        : 'placeholder-card',
      { disabled: element.isEnabled === false },
      `placeholder-${element.type}`,
    ]"
  >
    <div class="drag-handle">
      <GripVertical :size="16" aria-hidden="true" />
    </div>
    <template v-if="compact">
      <div class="role-icon">
        <el-icon :color="anchorColor"><component :is="anchorIcon" /></el-icon>
      </div>
      <div class="compact-title placeholder-text" :title="anchorDef?.name">
        {{ anchorDef?.name }}
      </div>
      <div class="message-actions-compact">
        <el-switch
          v-model="element.isEnabled"
          :aria-label="anchorDef?.name"
          :active-value="true"
          :inactive-value="false"
          size="small"
          @change="$emit('toggle-enabled')"
        />
      </div>
    </template>
    <template v-else>
      <div class="message-content">
        <div class="anchor-heading">
          <el-icon :color="anchorColor"><component :is="anchorIcon" /></el-icon>
          <span class="message-name">{{ anchorDef?.name }}</span>
        </div>
        <div class="message-text placeholder-text">
          {{ anchorDef?.description }}
        </div>
      </div>
      <div class="message-actions">
        <el-switch
          :aria-label="anchorDef?.name"
          v-model="element.isEnabled"
          :active-value="true"
          :inactive-value="false"
          size="small"
          @change="$emit('toggle-enabled')"
        />
      </div>
    </template>
  </div>

  <!-- 模板锚点 & 普通消息 - 紧凑模式 -->
  <div
    v-else-if="compact"
    class="message-card message-card-compact"
    :class="{
      disabled: element.isEnabled === false,
      'template-anchor-card-compact': isTemplateAnchor,
      'has-details': !!$slots.details,
    }"
    @click="!busy && $emit('edit', element)"
  >
    <div class="message-card-compact-main">
      <div class="drag-handle" @click.stop>
        <GripVertical :size="16" aria-hidden="true" />
      </div>
      <div class="role-icon" :title="roleLabel">
        <el-icon :color="roleColor"><component :is="roleIcon" /></el-icon>
      </div>
      <div class="compact-copy">
        <div class="compact-title" :title="compactTitle">
          {{ compactTitle }}
        </div>
        <el-tooltip
          v-if="messageDetails.length"
          :trigger="['hover', 'focus']"
          :show-after="300"
          placement="top"
        >
          <template #content>
            <div class="compact-tooltip">
              <div v-for="(detail, index) in messageDetails" :key="index">
                {{ detail }}
              </div>
            </div>
          </template>
          <div
            class="compact-meta"
            tabindex="0"
            role="group"
            :aria-label="messageDetails.join('，')"
          >
            <span class="compact-summary">{{
              messageDetails.slice(0, 2).join(" · ")
            }}</span>
            <span v-if="messageDetails.length > 2" class="compact-more">
              +{{ messageDetails.length - 2 }}
            </span>
          </div>
        </el-tooltip>
      </div>
      <div class="message-actions-compact" @click.stop>
        <slot name="header-actions" />
        <el-tooltip content="编辑消息" placement="top" :show-after="500">
          <el-button
            link
            size="small"
            :disabled="busy"
            :aria-label="`编辑消息：${compactTitle}`"
            @click="$emit('edit', element)"
          >
            <SquarePen :size="14" aria-hidden="true" />
          </el-button>
        </el-tooltip>
        <el-radio
          v-if="group?.selectionMode === 'radio'"
          :value="true"
          :model-value="element.isEnabled"
          :aria-label="compactTitle"
          size="small"
          :disabled="busy || group?.enabled === false"
          @change="props.onRadioChange ? props.onRadioChange(element) : null"
        />
        <el-switch
          v-else
          v-model="element.isEnabled"
          :aria-label="compactTitle"
          :active-value="true"
          :inactive-value="false"
          size="small"
          :disabled="busy || group?.enabled === false"
          @change="$emit('toggle-enabled')"
        />
      </div>
    </div>
    <div v-if="$slots.details" class="message-card-details" @click.stop>
      <slot name="details" />
    </div>
  </div>

  <!-- 完整列表 -->
  <div
    v-else
    class="message-card full-card"
    :class="{
      disabled: element.isEnabled === false,
      'template-anchor-card': isTemplateAnchor,
    }"
  >
    <div class="drag-handle">
      <GripVertical :size="16" aria-hidden="true" />
    </div>
    <div class="message-content full-content">
      <button
        type="button"
        class="message-name edit-title"
        :disabled="busy"
        :title="messageName || roleLabel"
        @click="$emit('edit', element)"
      >
        <el-icon v-if="!messageName" :color="roleColor"
          ><component :is="roleIcon"
        /></el-icon>
        <span>{{ messageName || roleLabel }}</span>
      </button>
      <div class="message-actions primary-actions">
        <slot name="header-actions" />
        <el-tooltip content="编辑消息" placement="top" :show-after="500">
          <el-button
            link
            size="small"
            :disabled="busy"
            :aria-label="`编辑消息：${messageName || roleLabel}`"
            @click="$emit('edit', element)"
          >
            <SquarePen :size="15" aria-hidden="true" />
          </el-button>
        </el-tooltip>
      </div>
      <DefineGroupMenu>
        <el-dropdown
          class="group-menu"
          :persistent="false"
          trigger="click"
          :disabled="busy"
          @command="(cmd: string) => emit('group-command', element, cmd)"
        >
          <button
            v-if="element.groupId"
            type="button"
            class="group-trigger"
            :disabled="busy"
            :title="group?.name"
            :aria-label="`更改消息组：${group?.name || '未知组'}`"
          >
            <span>{{ group?.name || "未知组" }}</span>
            <ChevronDown :size="12" aria-hidden="true" />
          </button>
          <el-button
            v-else
            link
            size="small"
            :disabled="busy"
            title="加入消息组"
            aria-label="加入消息组"
          >
            <FolderPlus :size="15" aria-hidden="true" />
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item
                v-for="g in presetGroups"
                :key="g.id"
                :command="`move:${g.id}`"
                :disabled="g.id === element.groupId"
              >
                <span class="group-option">
                  <span class="group-option-name" :title="g.name">{{
                    g.name
                  }}</span>
                  <span class="group-option-mode"
                    >{{ g.selectionMode === "radio" ? "单选" : "多选"
                    }}{{ g.enabled === false ? " · 已停用" : "" }}</span
                  >
                </span>
              </el-dropdown-item>
              <el-dropdown-item v-if="element.groupId" divided command="leave"
                >脱离当前组</el-dropdown-item
              >
              <el-dropdown-item v-else divided command="new"
                >新建组并加入</el-dropdown-item
              >
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </DefineGroupMenu>
      <div class="message-actions secondary-actions">
        <GroupMenu v-if="!element.groupId && presetGroups?.length" />
        <el-tooltip content="复制消息配置" placement="top" :show-after="500">
          <el-button
            link
            size="small"
            :disabled="busy"
            aria-label="复制消息配置"
            @click="$emit('copy', element)"
          >
            <Copy :size="15" aria-hidden="true" />
          </el-button>
        </el-tooltip>
        <el-tooltip
          v-if="!isTemplateAnchor"
          content="复制到下方"
          placement="top"
          :show-after="500"
        >
          <el-button
            link
            size="small"
            :disabled="busy"
            aria-label="复制到下方"
            @click="$emit('duplicate', element)"
          >
            <FilePlus2 :size="15" aria-hidden="true" />
          </el-button>
        </el-tooltip>
        <el-popconfirm
          title="确定要用剪贴板内容覆盖这条消息吗？"
          @confirm="$emit('paste', element)"
          width="220"
        >
          <template #reference>
            <el-button
              link
              size="small"
              :disabled="busy"
              title="粘贴并覆盖"
              aria-label="粘贴并覆盖"
            >
              <ClipboardPaste :size="15" aria-hidden="true" />
            </el-button>
          </template>
        </el-popconfirm>
        <el-popconfirm
          v-if="!isTemplateAnchor || anchorDef?.kind === 'source'"
          title="确定要删除这条预设消息吗？"
          @confirm="$emit('delete', element)"
          width="240"
        >
          <template #reference>
            <el-button
              link
              size="small"
              type="danger"
              :disabled="busy"
              title="删除消息"
              aria-label="删除消息"
            >
              <Trash2 :size="15" aria-hidden="true" />
            </el-button>
          </template>
        </el-popconfirm>
      </div>
      <div class="message-actions enable-action">
        <el-radio
          v-if="group?.selectionMode === 'radio'"
          :aria-label="messageName || roleLabel"
          :value="true"
          :model-value="element.isEnabled"
          size="small"
          :disabled="busy || group?.enabled === false"
          @change="props.onRadioChange ? props.onRadioChange(element) : null"
        />
        <el-switch
          v-else
          :aria-label="messageName || roleLabel"
          v-model="element.isEnabled"
          :active-value="true"
          :inactive-value="false"
          size="small"
          :disabled="busy || group?.enabled === false"
          @change="$emit('toggle-enabled')"
        />
      </div>
      <div
        v-if="messageName || messageDetails.length || element.groupId"
        class="message-meta"
      >
        <span v-if="messageName" class="role-label">
          <el-icon :color="roleColor"><component :is="roleIcon" /></el-icon>
          {{ roleLabel }}
        </span>
        <span
          v-for="(detail, index) in messageDetails"
          :key="index"
          class="message-detail"
          >{{ detail }}</span
        >
        <GroupMenu v-if="element.groupId" />
      </div>
      <div class="message-body">
        <slot name="details">
          <div class="message-text">
            {{ truncateText(displayContent ?? getMessageText(element), 120) }}
          </div>
        </slot>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { getMessageText } from "../../../../shared/chat/content";
import { computed, markRaw } from "vue";
import { createReusableTemplate } from "@vueuse/core";
import { Setting, User, Link } from "@element-plus/icons-vue";
import {
  Bot,
  ChevronDown,
  ClipboardPaste,
  Copy,
  FilePlus2,
  FolderPlus,
  GripVertical,
  SquarePen,
  Trash2,
} from "lucide-vue-next";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { MessageRole } from "@/shared/chat/types/common";
import type { PresetMessageGroup } from "../../../../shared/agents/types";
import {
  useAnchorRegistry,
  type AnchorDefinition,
} from "@/tools/llm-chat/composables/ui/useAnchorRegistry";
import { isPresetSourceAnchor } from "@/shared/chat/anchors";
import { presetToolConditions } from "@/shared/chat/tool-delivery";

interface Props {
  element: ChatMessageNode;
  compact: boolean;
  displayContent?: string;
  busy?: boolean;
  modelId?: string;
  tokenCount?: number;
  presetGroups?: PresetMessageGroup[];
  onRadioChange?: (msg: ChatMessageNode) => void;
}

interface Emits {
  (e: "edit", message: ChatMessageNode): void;
  (e: "copy", message: ChatMessageNode): void;
  (e: "duplicate", message: ChatMessageNode): void;
  (e: "paste", message: ChatMessageNode): void;
  (e: "delete", message: ChatMessageNode): void;
  (e: "toggle-enabled"): void;
  (e: "group-command", msg: ChatMessageNode, cmd: string): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();

const [DefineGroupMenu, GroupMenu] = createReusableTemplate();
const group = computed(() =>
  props.presetGroups?.find((g) => g.id === props.element.groupId)
);

const anchorRegistry = useAnchorRegistry();

function getAnchorDef(type?: string): AnchorDefinition | undefined {
  return type
    ? (anchorRegistry.getAnchorById(type) ??
        (isPresetSourceAnchor(type)
          ? {
              id: type,
              name: "消息来源暂不可用",
              description: "来源模块恢复后可继续使用，当前模板和设置已保留。",
              kind: "source",
              isSystem: false,
              hasTemplate: true,
            }
          : undefined))
    : undefined;
}

const isPurePlaceholder = computed(() => {
  const t = props.element.type;
  if (!t || t === "message") return false;
  const anchor = anchorRegistry.getAnchorById(t);
  return !!anchor && anchor.kind !== "dynamic_message" && !anchor.hasTemplate;
});

const anchorDef = computed(() => getAnchorDef(props.element.type));
const isTemplateAnchor = computed(() => anchorDef.value?.hasTemplate === true);
const anchorIcon = computed(() => anchorDef.value?.icon || Link);
const anchorColor = computed(
  () => anchorDef.value?.color || "var(--el-color-success)"
);

const roleIconMap: Record<MessageRole, any> = {
  system: markRaw(Setting),
  user: markRaw(User),
  assistant: markRaw(Bot),
  tool: markRaw(Bot),
};
const roleLabelMap: Record<MessageRole, string> = {
  system: "System",
  user: "User",
  assistant: "Assistant",
  tool: "Tool",
};
const roleColorMap: Record<MessageRole, string> = {
  system: "var(--el-color-info)",
  user: "var(--el-color-primary)",
  assistant: "var(--el-color-success)",
  tool: "var(--el-color-info)",
};

const roleIcon = computed(() => roleIconMap[props.element.role]);
const roleLabel = computed(() => roleLabelMap[props.element.role]);
const roleColor = computed(() => roleColorMap[props.element.role]);

const injectionLabel = computed(() => {
  const s = props.element.injectionStrategy;
  if (!s) return null;
  if (s.type === "advanced_depth" || (!s.type && s.depthConfig))
    return `深度 ${s.depthConfig}`;
  if (s.type === "depth" || (!s.type && s.depth !== undefined))
    return `深度 ${s.depth}`;
  if (s.type === "anchor" || (!s.type && s.anchorTarget)) {
    const target = getAnchorDef(s.anchorTarget)?.name || s.anchorTarget;
    return target
      ? `${target}${s.anchorPosition === "before" ? "前" : "后"}`
      : "锚点注入";
  }
  return null;
});

const messageName = computed(
  () =>
    props.element.name?.trim() ||
    (isTemplateAnchor.value ? anchorDef.value?.name : "")
);
const compactTitle = computed(() => {
  if (messageName.value) return messageName.value;
  return truncateText(
    props.displayContent ?? getMessageText(props.element),
    60
  );
});

const messageDetails = computed(() => {
  const message = props.element;
  const details: string[] = [];
  if (injectionLabel.value) details.push(injectionLabel.value);
  if (message.modelMatch?.enabled) details.push("限定模型");
  if (isTemplateAnchor.value && anchorDef.value) {
    const name = anchorDef.value.name;
    details.push(name === messageName.value ? "模板锚点" : `模板：${name}`);
  }
  if (message.roleSwitchMatch?.enabled)
    details.push(`匹配时 ${message.role === "system" ? "User" : "System"}`);
  if (message.turnScopedSystem) details.push("本轮指令");
  if (message.toolCondition)
    details.push(presetToolConditions[message.toolCondition]);
  if (message.presetAttachments?.length)
    details.push(`${message.presetAttachments.length} 个附件`);
  if (props.tokenCount !== undefined)
    details.push(`${props.tokenCount} tokens`);
  return details;
});

function truncateText(text: string, maxLength: number): string {
  if (!text) return "(空内容)";
  const cleaned = text.replace(/\s+/g, " ").trim();
  return cleaned.length <= maxLength
    ? cleaned
    : cleaned.substring(0, maxLength) + "...";
}
</script>

<style scoped>
.message-card {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 14px 12px 8px;
  background-color: var(--card-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
}

.message-card:not(.message-card-compact) {
  backdrop-filter: blur(var(--ui-blur));
}

.message-card:hover {
  border-color: var(--el-color-primary);
}

.message-card.disabled .message-name,
.message-card.disabled .message-text {
  color: var(--el-text-color-secondary);
}

.edit-title:focus-visible,
.group-trigger:focus-visible {
  outline: 1px solid var(--el-color-primary);
  outline-offset: 2px;
}

.message-card.disabled .edit-title .el-icon {
  opacity: 0.65;
}

.placeholder-card,
.template-anchor-card {
  border-style: dashed;
}

.placeholder-card.placeholder-chat_history,
.template-anchor-card.template-anchor-chat_history {
  background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
  border-color: var(--el-color-warning-light-5);
}
.placeholder-card.placeholder-chat_history:hover,
.template-anchor-card.template-anchor-chat_history:hover {
  border-color: var(--el-color-warning);
  background: color-mix(in srgb, var(--el-color-warning) 20%, transparent);
}

.template-anchor-card {
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
  border-color: var(--el-color-primary-light-5);
}
.template-anchor-card:hover {
  border-color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 20%, transparent);
}

.placeholder-text {
  color: var(--el-text-color-secondary);
  font-style: italic;
}

.drag-handle {
  display: flex;
  align-items: center;
  cursor: grab;
  color: var(--el-text-color-secondary);
  padding: 5px 2px;
  user-select: none;
  touch-action: none;
}
.drag-handle:active {
  cursor: grabbing;
}
.drag-handle:hover {
  color: var(--el-color-primary);
}

.message-content {
  flex: 1;
  min-width: 0;
}

.full-card {
  container-type: inline-size;
}

.full-content {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto auto;
  grid-template-areas:
    "name primary secondary toggle"
    "meta meta meta meta"
    "body body body body";
  align-items: center;
  column-gap: 4px;
}

.anchor-heading,
.edit-title {
  display: flex;
  align-items: center;
  gap: 7px;
}

.message-name {
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  line-height: 1.45;
}

.edit-title,
.group-trigger {
  background: none;
  border: 0;
  min-width: 0;
  padding: 0;
  text-align: left;
  cursor: pointer;
}

.edit-title {
  grid-area: name;
  justify-self: start;
  max-width: 100%;
  min-height: 26px;
  border-radius: 3px;
}

.edit-title .el-icon {
  font-size: 16px;
  flex: none;
}

.edit-title span,
.group-trigger span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.message-meta {
  grid-area: meta;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  margin-top: 2px;
  min-width: 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.message-detail {
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.role-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--el-text-color-regular);
}

.role-label .el-icon {
  font-size: 14px;
}

.group-menu {
  min-width: 0;
  max-width: 100%;
}

.group-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: min(100%, 18em);
  padding: 1px 5px 1px 7px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
  color: var(--el-color-primary);
  font-size: 12px;
  line-height: 1.5;
}

.group-trigger:hover,
.group-trigger[aria-expanded="true"] {
  background: color-mix(in srgb, var(--el-color-primary) 18%, transparent);
}

.group-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
  min-width: 0;
}

.group-option-name {
  max-width: min(20em, 50vw);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.group-option-mode {
  flex: none;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.group-trigger svg {
  flex: none;
}

.message-card .edit-title:hover {
  color: var(--el-color-primary);
}

.message-body {
  grid-area: body;
  min-width: 0;
  margin-top: 6px;
}

.message-text {
  font-size: 13px;
  color: var(--el-text-color-regular);
  line-height: 1.6;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
}

.primary-actions {
  grid-area: primary;
}
.secondary-actions {
  grid-area: secondary;
}
.enable-action {
  grid-area: toggle;
  margin-left: 6px;
}

@container (max-width: 440px) {
  .full-content {
    grid-template-columns: minmax(0, 1fr) auto auto;
    grid-template-areas:
      "name primary toggle"
      "meta meta meta"
      "body body body"
      "secondary secondary secondary";
  }
  .secondary-actions {
    justify-self: end;
    margin-top: 6px;
  }
}

.message-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.message-actions > * {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.message-actions .el-button {
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 4px;
  color: var(--el-text-color-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.message-actions .el-button[aria-expanded="true"],
.message-actions .el-button:hover {
  background-color: color-mix(
    in srgb,
    var(--el-color-primary) 10%,
    transparent
  );
  color: var(--el-color-primary);
}

.message-actions .el-button.el-button--danger:hover {
  background-color: color-mix(in srgb, var(--el-color-danger) 10%, transparent);
  color: var(--el-color-danger);
}

/* 紧凑模式：名称和配置共用中间一列，操作区始终靠右。 */
.message-card-compact {
  background: transparent;
  border-color: transparent;
  align-items: center;
  gap: 6px;
  padding: 6px 10px 6px 6px;
  min-height: 38px;
  box-sizing: border-box;
  border-radius: 6px;
  cursor: pointer;
}

.message-card-compact.has-details {
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
}

.message-card-compact-main {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 30px;
}

.message-card-details,
.placeholder-card-compact {
  min-width: 0;
  cursor: default;
}

.message-card-compact:hover {
  background-color: color-mix(in srgb, var(--el-color-primary) 8%, transparent);
}

.message-card-compact.disabled .compact-title {
  color: var(--el-text-color-secondary);
}

.message-card-compact.disabled .role-icon {
  opacity: 0.65;
}

.placeholder-card-compact,
.template-anchor-card-compact {
  border-style: dashed;
}

.placeholder-card-compact.placeholder-chat_history {
  background: color-mix(in srgb, var(--el-color-warning) 10%, transparent);
  border-color: var(--el-color-warning-light-5);
}
.placeholder-card-compact.placeholder-user_profile,
.template-anchor-card-compact {
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
  border-color: var(--el-color-primary-light-5);
}

.message-card-compact .drag-handle {
  flex: none;
  padding: 5px 1px;
}

.role-icon {
  display: flex;
  font-size: 16px;
  flex: none;
}

.compact-copy,
.placeholder-card-compact .compact-title {
  flex: 1;
  min-width: 0;
}

.compact-title,
.compact-summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.compact-title {
  font-size: 13px;
  line-height: 1.4;
  color: var(--el-text-color-regular);
}

.compact-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--el-text-color-secondary);
}

.compact-more {
  flex: none;
  font-variant-numeric: tabular-nums;
}

.compact-tooltip {
  max-width: min(320px, 80vw);
  overflow-wrap: anywhere;
}

.message-actions-compact {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.el-button {
  margin: 0;
}

/* 增强 el-radio 在半透明主题下的可见性 */
:deep(.el-radio__inner) {
  border-width: 2px;
  border-color: var(--el-text-color-secondary);
  background-color: transparent;
}

:deep(.el-radio__inner:hover) {
  border-color: var(--el-color-primary);
}

:deep(.el-radio.is-checked .el-radio__inner) {
  border-color: var(--el-color-primary);
  background-color: var(--el-color-primary);
}

:deep(.el-radio.is-disabled .el-radio__inner) {
  border-color: var(--el-text-color-placeholder);
  background-color: transparent;
}

:deep(.el-radio.is-disabled.is-checked .el-radio__inner) {
  border-color: var(--el-text-color-placeholder);
  background-color: var(--el-text-color-placeholder);
}
</style>
