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
    :model-value="visible"
    @update:model-value="close"
    title="新建用户档案"
    width="480px"
    :close-on-backdrop-click="false"
    :before-close="() => !busy"
  >
    <template #content>
      <el-form
        label-position="top"
        @submit.prevent="save"
        :disabled="busy || !!createdId"
      >
        <el-form-item label="希望 AI 怎么称呼你？" required>
          <el-input
            v-model="name"
            placeholder="输入称呼"
            maxlength="50"
            show-word-limit
            autofocus
            @keydown.enter.prevent="save"
          />
        </el-form-item>
        <el-form-item label="头像（可选）"
          ><AvatarSelector v-model="icon" :name-for-fallback="name"
        /></el-form-item>
        <el-form-item label="个人描述（可选）"
          ><el-input
            v-model="content"
            type="textarea"
            :rows="3"
            maxlength="20000"
            placeholder="例如：我喜欢简短的回答。"
        /></el-form-item>
      </el-form>
      <p v-if="activate" class="hint">
        保存后设为全局档案。已绑定档案的智能体继续使用各自的选择。
      </p>
      <p v-if="failure" role="alert">{{ failure }}</p>
    </template>
    <template #footer>
      <el-button :disabled="busy" @click="close">{{
        createdId ? "关闭" : "取消"
      }}</el-button>
      <el-button
        type="primary"
        :loading="busy"
        :disabled="!name.trim()"
        @click="save"
        >{{
          createdId ? "重试使用" : activate ? "创建并使用" : "创建"
        }}</el-button
      >
    </template>
  </BaseDialog>
</template>
<script setup lang="ts">
import { ref } from "vue";
import AvatarSelector from "@/components/common/AvatarSelector.vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useUserProfileStore } from "../../stores/userProfileStore";
const props = defineProps<{ visible: boolean; activate?: boolean }>();
const emit = defineEmits<{
  "update:visible": [value: boolean];
  created: [id: string];
}>();
const store = useUserProfileStore();
const errors = createModuleErrorHandler("CreateUserProfile");
const name = ref(""),
  icon = ref(""),
  content = ref(""),
  failure = ref(""),
  createdId = ref("");
const busy = ref(false);
function close() {
  if (busy.value) return;
  name.value =
    icon.value =
    content.value =
    failure.value =
    createdId.value =
      "";
  emit("update:visible", false);
}
async function save() {
  if (busy.value || !name.value.trim()) return;
  busy.value = true;
  try {
    createdId.value ||= await store.createProfile(
      name.value.trim(),
      content.value.trim(),
      { icon: icon.value.trim() || undefined }
    );
    if (props.activate) await store.selectGlobalProfile(createdId.value);
    emit("created", createdId.value);
  } catch (error) {
    failure.value = createdId.value
      ? "档案已创建，切换全局档案失败。请重试或从标题栏选择。"
      : "创建失败，请保留内容并重试。";
    errors.error(error, failure.value);
    return;
  } finally {
    busy.value = false;
  }
  close();
}
</script>
<style scoped>
.hint,
[role="alert"] {
  font-size: 13px;
  margin: 0;
  line-height: 1.6;
  color: var(--text-color-secondary);
}
[role="alert"] {
  color: var(--el-color-danger);
}
</style>
