<script setup lang="ts">
import { presetMessageText } from "@shared/shared/chat/preset-content";
import { computed } from "vue";
import {
  presetPartContent,
  type PresetChoicePart,
} from "@aiohub/agent-preset-core";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-vue-next";
import { useI18n } from "@/i18n";
import type { PresetMessage, PresetMessageGroup } from "../types/agent";

const props = defineProps<{
  message: PresetMessage;
  group?: PresetMessageGroup;
  groups: PresetMessageGroup[];
  tokenCount: number;
  tokenizerLabel: string;
  expanded?: boolean;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  dragging?: boolean;
}>();
const emit = defineEmits<{
  edit: [];
  selectOption: [partId: string, optionId: string];
  setPartEnabled: [partId: string, enabled: boolean];
  toggle: [];
  move: ["up" | "down"];
  clone: [];
  remove: [];
  moveGroup: [groupId?: string];
  dragStart: [event: PointerEvent];
  "update:expanded": [value: boolean];
}>();
const { useScopedT } = useI18n();
const t = useScopedT("tools.agent-manager.PresetEditor");
const roleLabel = computed(
  () =>
    ({ system: "System", user: "User", assistant: "Assistant" })[
      props.message.role
    ]
);
const preview = computed(() => {
  try {
    return (
      presetMessageText(props.message).replace(/\s+/g, " ").trim() ||
      t("空消息")
    );
  } catch (error) {
    return (error as Error).message;
  }
});
const disabled = computed(
  () => props.message.isEnabled === false || props.group?.enabled === false
);

const parts = computed(() => props.message.presetComposition?.parts ?? []);
const selectedIndex = (part: PresetChoicePart) =>
  part.options.findIndex((option) => option.id === part.selectedOptionId);
function step(part: PresetChoicePart, delta: number) {
  const option = part.options[selectedIndex(part) + delta];
  if (option && !disabled.value && part.enabled !== false)
    emit("selectOption", part.id, option.id);
}

function moveGroup(event: Event): void {
  const groupId = (event.target as HTMLSelectElement).value;
  emit("moveGroup", groupId || undefined);
}
</script>

<template>
  <article
    class="message-card"
    :class="[{ disabled, expanded, dragging }, `role-${message.role}`]"
    :data-message-id="message.id"
  >
    <button
      class="drag-handle"
      type="button"
      :aria-label="t('拖拽排序')"
      @pointerdown.prevent="emit('dragStart', $event)"
      @contextmenu.prevent
    >
      <GripVertical :size="18" />
    </button>
    <button
      class="card-main"
      type="button"
      :aria-expanded="!!expanded"
      @click="emit('update:expanded', !expanded)"
    >
      <div class="card-heading">
        <span class="role-pill">{{ roleLabel }}</span>
        <strong>{{ message.name || t("未命名预设") }}</strong>
        <span v-if="group" class="group-pill">{{ group.name }}</span>
      </div>
      <p :class="{ unclamped: expanded }">{{ preview }}</p>
      <small>
        ~{{ tokenCount }} tokens · {{ tokenizerLabel }}
        <span v-if="message.injectionStrategy"> · {{ t("注入策略") }}</span>
        <span v-if="message.modelMatch?.enabled"> · {{ t("模型限定") }}</span>
      </small>
    </button>
    <div v-if="parts.length && expanded" class="composition-choices">
      <div
        v-for="(part, partIndex) in parts"
        :key="part.id"
        :class="{ muted: part.enabled === false }"
      >
        <label class="part-check-target">
          <input
            type="checkbox"
            :checked="part.enabled !== false"
            :disabled="disabled"
            :aria-label="t('选入片段', { index: partIndex + 1 })"
            @click.stop
            @change="
              emit(
                'setPartEnabled',
                part.id,
                ($event.target as HTMLInputElement).checked
              )
            "
          />
        </label>
        <div class="part-body">
          <strong v-if="part.name">{{ part.name }}</strong>
          <span class="choice-preview" :title="presetPartContent(part)">{{
            presetPartContent(part).replace(/\s+/g, " ").trim() ||
            (part.kind === "choice" && part.selectedOptionId === null
              ? t("留空")
              : t("空内容"))
          }}</span>
        </div>
        <div v-if="part.options.length > 1" class="branch-control">
          <button
            type="button"
            :disabled="
              disabled || part.enabled === false || selectedIndex(part) <= 0
            "
            :aria-label="t('上一个备选', { index: partIndex + 1 })"
            @click="step(part, -1)"
          >
            <ChevronLeft :size="18" />
          </button>
          <span
            >{{ selectedIndex(part) < 0 ? "—" : selectedIndex(part) + 1 }} /
            {{ part.options.length }}</span
          >
          <button
            type="button"
            :disabled="
              disabled ||
              part.enabled === false ||
              !part.options.length ||
              selectedIndex(part) >= part.options.length - 1
            "
            :aria-label="t('下一个备选', { index: partIndex + 1 })"
            @click="step(part, 1)"
          >
            <ChevronRight :size="18" />
          </button>
        </div>
      </div>
    </div>
    <div class="card-actions">
      <label class="switch" @click.stop>
        <input
          :checked="message.isEnabled !== false"
          :disabled="group?.enabled === false"
          type="checkbox"
          @change="emit('toggle')"
        />
        <i />
      </label>
      <details @click.stop>
        <summary :aria-label="t('更多操作')">
          <MoreHorizontal :size="19" />
        </summary>
        <div class="menu">
          <button type="button" @click="emit('edit')">
            <Pencil :size="16" />{{ t("编辑") }}
          </button>
          <button type="button" @click="emit('clone')">
            {{ t("复制一份") }}
          </button>
          <label class="group-move">
            {{ t("移动到") }}
            <select :value="message.groupId || ''" @change="moveGroup">
              <option value="">{{ t("不分组") }}</option>
              <option v-for="item in groups" :key="item.id" :value="item.id">
                {{ item.name }}
              </option>
            </select>
          </label>
          <button
            type="button"
            :disabled="!canMoveUp"
            @click="emit('move', 'up')"
          >
            {{ t("上移") }}
          </button>
          <button
            type="button"
            :disabled="!canMoveDown"
            @click="emit('move', 'down')"
          >
            {{ t("下移") }}
          </button>
          <button class="danger" type="button" @click="emit('remove')">
            <Trash2 :size="16" />{{ t("删除") }}
          </button>
        </div>
      </details>
      <ChevronDown
        class="expand-icon"
        :size="17"
        :class="{ rotate: expanded }"
      />
    </div>
  </article>
</template>

<style scoped>
.composition-choices .part-body strong {
  max-width: 100px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.part-check-target {
  display: grid;
  place-items: center;
  min-width: 40px;
  min-height: 40px;
  flex-shrink: 0;
}
.part-check-target input {
  width: 18px;
  height: 18px;
  margin: 0;
  accent-color: var(--color-primary);
}
.composition-choices .muted .choice-preview,
.composition-choices .muted .part-body strong {
  opacity: 0.5;
}
.composition-choices {
  grid-column: 2 / -1;
  grid-row: 2;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 8px;
}
.composition-choices > div {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.composition-choices .part-body {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}
.composition-choices .branch-control {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 4px;
}
.composition-choices .choice-preview {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.composition-choices button {
  display: grid;
  place-items: center;
  background: transparent;
  color: var(--text-color);
  border: 0;
  min-width: 40px;
  min-height: 40px;
}
.composition-choices button:disabled {
  opacity: 0.35;
}

.message-card {
  padding: 12px 10px;
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
  border: var(--border-width) solid var(--border-color);

  border-radius: var(--app-radius-md);
  background: var(--card-bg);
  transition:
    opacity 0.16s,
    transform 0.16s;

  --message-role-tone: var(--primary-color);
}
.card-actions {
  grid-column: 3;
  grid-row: 1;
}
.message-card.role-user {
  --message-role-tone: var(--primary-color);
}
.message-card.role-assistant {
  --message-role-tone: var(--success-color);
}
.message-card.disabled {
  opacity: 0.5;
}
.message-card.dragging {
  z-index: 2;
  opacity: 0.72;
  transform: scale(0.99);
}
.drag-handle,
.card-main,
summary,
.menu button {
  border: 0;
  color: inherit;
  background: transparent;
}
.drag-handle {
  padding: 4px;
  min-width: 44px;
  min-height: 44px;
  color: var(--text-color-light);
  touch-action: none;
}
.card-main {
  min-width: 0;
  padding: 0;
  text-align: left;
}
.card-heading {
  min-width: 0;
  display: flex;
  gap: 6px;
  align-items: center;
}
.card-heading strong {
  overflow: hidden;
  font-size: var(--font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.role-pill,
.group-pill {
  padding: 2px 6px;
  border-radius: 999px;
  color: var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 14%, transparent);
  font-size: var(--font-size-xs);
  white-space: nowrap;
}
.group-pill {
  color: var(--text-color-light);
  background: var(--input-bg);
}
p {
  margin: 6px 0 3px;
  display: -webkit-box;
  overflow: hidden;
  color: var(--text-color-light);
  font-size: var(--font-size-sm);
  line-height: 1.35;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
}
.unclamped {
  display: block;
}
small {
  color: var(--text-color-light);
  font-size: var(--font-size-xs);
}
.card-actions {
  display: flex;
  gap: 4px;
  align-items: center;
}
.switch input {
  display: none;
}
.switch i {
  position: relative;
  width: 32px;
  height: 18px;
  display: block;
  border-radius: 99px;
  background: var(--border-color);
}
.switch i::after {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
  content: "";
  transition: 0.18s;
}
.switch input:checked + i {
  background: var(--primary-color);
}
.switch input:checked + i::after {
  transform: translateX(14px);
}
.switch input:disabled + i {
  opacity: 0.55;
}
details {
  position: relative;
}
summary {
  padding: 5px;
  display: flex;
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
.menu {
  position: absolute;
  top: 30px;
  right: 0;
  z-index: 5;
  min-width: 116px;
  padding: 5px;
  border: var(--border-width) solid var(--border-color);
  border-radius: var(--app-radius-md);
  background: var(--card-bg);
  box-shadow: 0 8px 24px #0002;
}
.menu button {
  width: 100%;
  padding: 8px;
  min-height: 44px;
  display: flex;
  gap: 7px;
  text-align: left;
  font-size: var(--font-size-xs);
}
.group-move {
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--text-color-light);
  font-size: var(--font-size-xs);
}
.group-move select {
  max-width: 150px;
  padding: 6px;
  border: var(--border-width) solid var(--border-color);
  border-radius: var(--app-radius-md);
  color: var(--text-color);
  background: var(--input-bg);
  font: inherit;
}
.menu button:disabled {
  opacity: 0.4;
}
.menu .danger {
  color: var(--danger-color);
}
.expand-icon {
  color: var(--text-color-light);
  transition: 0.18s;
}
.rotate {
  transform: rotate(180deg);
}

.role-pill {
  color: var(--message-role-tone);
  background: color-mix(in srgb, var(--message-role-tone) 12%, transparent);
}
</style>
