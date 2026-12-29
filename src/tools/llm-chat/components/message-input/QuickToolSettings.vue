<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref, toRaw } from "vue";
import { ElPopover } from "element-plus";
import { Settings, X } from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import RoleToolSettingsEditor from "@/tools/tool-calling/components/RoleToolSettingsEditor.vue";
import type { RoleToolSettings } from "@/tools/tool-calling/components/roleToolSettings";
import type { ToolArguments } from "@/shared/runtime/tools";
const props = defineProps<{
  toolId: string;
  compactWindow: boolean;
  title: string;
  agentName: string;
  settings: RoleToolSettings;
  modelValue: ToolArguments;
}>();
const emit = defineEmits<{ "update:modelValue": [value: ToolArguments] }>();
const bubble = ref(false),
  dialog = ref(false);
const trigger = ref<HTMLButtonElement>();
const draft = ref<ToolArguments>({});
const valid = ref(true);
function onTriggerEscape(event: KeyboardEvent) {
  if (!bubble) return;
  event.stopPropagation();
  closeBubble();
}
function closeBubble() {
  bubble.value = false;
  trigger.value?.focus({ preventScroll: true });
}
function openDialog() {
  draft.value = structuredClone(toRaw(props.modelValue));
  valid.value = true;
  dialog.value = true;
}
function save() {
  if (!valid.value) return;
  emit("update:modelValue", draft.value);
  dialog.value = false;
}
</script>
<template>
  <el-popover
    v-if="settings.compact && (!compactWindow || bubble) && !dialog"
    v-model:visible="bubble"
    placement="bottom-end"
    trigger="click"
    :width="320"
    :persistent="false"
    :show-after="0"
    :hide-after="0"
    popper-class="quick-tool-popover"
  >
    <template #reference>
      <button
        type="button"
        class="action"
        ref="trigger"
        :aria-label="title"
        :title="title"
        :aria-expanded="bubble"
        @keydown.esc="onTriggerEscape"
      >
        <Settings :size="14" />
      </button>
    </template>
    <div v-if="bubble" class="quick-content" @keydown.esc.stop="closeBubble">
      <div class="quick-title">
        <span>{{ title }} · {{ agentName }}</span
        ><button
          type="button"
          aria-label="关闭设置"
          class="action"
          @click="closeBubble"
        >
          <X :size="14" />
        </button>
      </div>
      <RoleToolSettingsEditor
        inline-selects
        :settings="settings"
        :tool-id="toolId"
        :model-value="modelValue"
        @update:model-value="emit('update:modelValue', $event)"
      />
    </div>
  </el-popover>
  <template v-else>
    <button
      type="button"
      class="action"
      :title="title"
      :aria-label="title"
      aria-haspopup="dialog"
      :aria-expanded="dialog"
      @click="openDialog"
    >
      <Settings :size="14" />
    </button>
    <BaseDialog
      v-if="dialog"
      v-model="dialog"
      :title="title + ' · ' + agentName"
      width="480px"
      max-width="94vw"
      :close-on-backdrop-click="false"
    >
      <RoleToolSettingsEditor
        :settings="settings"
        :tool-id="toolId"
        v-model="draft"
        @valid="valid = $event"
      />
      <template #footer
        ><el-button @click="dialog = false">取消</el-button
        ><el-button type="primary" :disabled="!valid" @click="save"
          >保存</el-button
        ></template
      >
    </BaseDialog>
  </template>
</template>
<style scoped>
.quick-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  color: var(--text-color-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
  margin-bottom: 4px;
}
.quick-content {
  max-height: 60vh;
  overflow: auto;
  overscroll-behavior: contain;
}
.action {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-color-secondary);
  cursor: pointer;
  flex: none;
}
.action:hover,
.action[aria-expanded="true"] {
  background: color-mix(in srgb, var(--primary-color) 10%, transparent);
  color: var(--primary-color);
}
:global(.el-popper.quick-tool-popover) {
  max-width: calc(100vw - 24px);
  box-sizing: border-box;
  backdrop-filter: blur(var(--ui-blur));
}
</style>
