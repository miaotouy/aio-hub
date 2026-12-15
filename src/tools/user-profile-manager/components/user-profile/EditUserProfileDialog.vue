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
    width="80%"
    maxWidth="1200px"
  >
    <template #content>
      <div v-if="editor" :inert="busy">
        <UserProfileForm
          :model-value="editor.draft"
          @update:model-value="updateForm"
          :profile-id="editor.draft.id"
          :required="true"
          :description-rows="8"
          :show-metadata="true"
          :showUpload="true"
          icon-placeholder="输入 emoji、路径或选择图像（可选）"
          icon-hint="可以输入 emoji、从预设选择、上传头像或输入绝对路径"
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
import { shallowRef, computed, watch } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import EditorConflictBar from "@/components/common/EditorConflictBar.vue";
import UserProfileForm from "./UserProfileForm.vue";
import { createProfileEditor } from "../../composables/useProfileEditor";
import { type UserProfile } from "@/shared/user-profiles/types";

const props = defineProps<{ visible: boolean; profile: UserProfile | null }>();
const emit = defineEmits<{ "update:visible": [visible: boolean] }>();
const editor = shallowRef<ReturnType<typeof createProfileEditor>>();
const busy = computed(() => !!editor.value?.busy.value);
const conflict = computed(() => editor.value?.conflict.value);
watch(
  [() => props.visible, () => props.profile?.id],
  () => {
    if (!props.visible) editor.value = undefined;
    else if (props.profile) editor.value = createProfileEditor(props.profile);
  },
  { immediate: true }
);
function handleVisibleChange(value: boolean) {
  if (!busy.value) emit("update:visible", value);
}
function updateForm(value: Partial<UserProfile>) {
  if (editor.value && !busy.value && value.id === editor.value.draft.id)
    Object.assign(editor.value.draft, value);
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
  if (
    (await current.perform(action)) &&
    current === editor.value &&
    action !== "reload"
  )
    emit("update:visible", false);
}
</script>
<style scoped>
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
}
</style>
