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
  <BaseDialog
    :modelValue="visible"
    @update:modelValue="handleVisibleChange"
    title="编辑用户档案"
    dialog-class="profile-edit-dialog"
    :close-on-backdrop-click="false"
    :width="maximized ? '100%' : 'max(92%, min(96%, 720px))'"
    :max-width="maximized ? '100%' : '1380px'"
    :height="maximized ? '100%' : 'min(90vh, 960px)'"
    max-height="100%"
  >
    <template #header>
      <h3>编辑用户档案</h3>
      <el-button
        text
        circle
        :icon="maximized ? Minimize : Maximize"
        :aria-label="maximized ? '还原窗口' : '最大化'"
        :title="maximized ? '还原窗口' : '最大化'"
        @click="maximized = !maximized"
      />
    </template>
    <template #content>
      <div v-if="editor" class="profile-body" :inert="busy">
        <UserProfileForm
          :key="editor.draft.id"
          :model-value="editor.draft"
          @update:model-value="updateForm"
          :profile-id="editor.draft.id"
          :initial-section="initialSection"
          :autofocus-description="!initialSection"
          embedded-header
        />
      </div>
    </template>
    <template #footer>
      <div class="profile-footer">
        <EditorConflictBar
          v-if="conflict"
          :conflict="conflict"
          :busy="busy"
          @reload="submit('reload')"
          @keep="submit('keep')"
          @retry="submit('retry')"
        />
        <div class="profile-actions">
          <span role="status"
            ><Check v-if="saveState === '已保存'" :size="15" />{{
              saveState
            }}</span
          >
          <el-button :disabled="busy" @click="handleVisibleChange(false)"
            >取消</el-button
          >
          <el-button
            type="primary"
            :loading="busy"
            @click="submit('save')"
            :disabled="!editor?.draft.name.trim() || !!conflict"
            >保存</el-button
          >
        </div>
      </div>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { Check, Maximize, Minimize } from "lucide-vue-next";
import { shallowRef, computed, watch, ref } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import EditorConflictBar from "@/components/common/EditorConflictBar.vue";
import UserProfileForm from "./UserProfileForm.vue";
import { createProfileEditor } from "../../composables/useProfileEditor";
import { type UserProfile } from "@/shared/user-profiles/types";

const props = defineProps<{
  visible: boolean;
  profile: UserProfile | null;
  initialSection?: "assets";
}>();
const emit = defineEmits<{ "update:visible": [visible: boolean] }>();
const editor = shallowRef<ReturnType<typeof createProfileEditor>>();
const busy = computed(() => !!editor.value?.busy.value);
const conflict = computed(() => editor.value?.conflict.value);
const maximized = ref(false);
const changed = ref(false);
const saveFailed = ref(false);
const saveState = computed(() => {
  if (conflict.value) return "待处理保存冲突";
  if (busy.value) return "处理中…";
  if (saveFailed.value) return "保存失败";
  return changed.value ? "有未保存修改" : "已保存";
});
watch(
  [() => props.visible, () => props.profile?.id],
  () => {
    maximized.value = false;
    changed.value = saveFailed.value = false;
    if (!props.visible) editor.value = undefined;
    else if (props.profile) editor.value = createProfileEditor(props.profile);
  },
  { immediate: true }
);
function handleVisibleChange(value: boolean) {
  if (!busy.value) emit("update:visible", value);
}
function updateForm(value: Partial<UserProfile>) {
  if (editor.value && !busy.value && value.id === editor.value.draft.id) {
    Object.assign(editor.value.draft, value);
    changed.value = true;
    saveFailed.value = false;
  }
}
async function submit(action: "save" | "reload" | "keep" | "retry") {
  const current = editor.value;
  if (!current || busy.value) return;
  const draft = current.draft;
  if (action === "save" || action === "keep") {
    if (!draft.name.trim()) return;
    draft.name = draft.name.trim();
    draft.content = draft.content.trim();
    draft.icon = draft.icon?.trim();
    draft.displayName = draft.displayName?.trim();
  }
  const saved = await current.perform(action);
  if (current !== editor.value) return;
  saveFailed.value = !saved;
  if (saved) {
    changed.value = false;
    if (action !== "reload") emit("update:visible", false);
  }
}
</script>
<style scoped>
.profile-body {
  height: 100%;
}
h3 {
  margin: 0 auto 0 0;
  font-size: 18px;
  font-weight: 600;
}
.profile-actions > span {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-color-secondary);
  margin-right: auto;
}
:global(.profile-edit-dialog) {
  box-sizing: border-box;
}
:global(.profile-edit-dialog:focus) {
  outline: none;
}
:global(.profile-edit-dialog > .dialog-content) {
  padding: 0;
}
:global(.profile-edit-dialog > .dialog-header) {
  padding: 10px 16px;
  gap: 4px;
}
:global(.profile-edit-dialog > .dialog-footer) {
  padding: 12px 20px;
}
/* 宽窗的标签栏两边留给标题与窗口操作，窄窗恢复两行。 */
@media (min-width: 840px) {
  :global(.profile-edit-dialog > .dialog-header) {
    position: absolute;
    inset: 0 0 auto;
    box-sizing: border-box;
    height: 60px;
    z-index: 1;
    pointer-events: none;
    border-bottom: 0;
  }
  :global(.profile-edit-dialog > .dialog-header button) {
    pointer-events: auto;
  }
}
.profile-footer {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  width: 100%;
  min-width: 0;
}
.profile-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  flex-wrap: wrap;
  row-gap: 4px;
}
</style>
