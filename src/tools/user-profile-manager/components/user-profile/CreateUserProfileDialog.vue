<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<template>
  <EditUserProfileDialog
    v-if="assetProfile"
    :visible="visible"
    :profile="assetProfile"
    initial-section="assets"
    @update:visible="finishCreation"
  />
  <BaseDialog
    v-else
    :model-value="visible"
    title="新建用户档案"
    width="780px"
    height="min(88vh, 780px)"
    content-class="profile-create-body"
    :close-on-backdrop-click="false"
    :before-close="() => !busy"
    @update:model-value="close"
  >
    <template #content>
      <div class="create-form" :inert="busy || !!createdId">
        <UserProfileForm
          :model-value="form"
          :description-rows="5"
          save-state="待创建"
          @update:model-value="updateForm"
          @save-and-add="save(true)"
          @submit="save(false)"
        />
      </div>
      <p v-if="activate" class="hint">
        保存后设为全局档案。已绑定档案的智能体继续使用各自的选择。
      </p>
      <p v-if="failure" class="failure" role="alert">{{ failure }}</p>
    </template>
    <template #footer>
      <el-button :disabled="busy" @click="close">{{
        createdId ? "关闭" : "取消"
      }}</el-button>
      <el-button
        type="primary"
        :loading="busy"
        :disabled="!form.name.trim()"
        @click="save(false)"
      >
        {{ createdId ? "重试使用" : activate ? "创建并使用" : "创建" }}
      </el-button>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { ref, shallowRef, watch } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import {
  createDefaultUserProfileConfig,
  type UserProfile,
  type UserProfileEditData,
} from "@/shared/user-profiles/types";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useUserProfileStore } from "../../stores/userProfileStore";
import UserProfileForm from "./UserProfileForm.vue";
import EditUserProfileDialog from "./EditUserProfileDialog.vue";

const props = defineProps<{ visible: boolean; activate?: boolean }>();
const emit = defineEmits<{
  "update:visible": [value: boolean];
  created: [id: string];
}>();
const store = useUserProfileStore();
const errors = createModuleErrorHandler("CreateUserProfile");
const form = ref(createDefaultUserProfileConfig());
const failure = ref("");
const createdId = ref("");
const busy = ref(false);
const assetProfile = shallowRef<UserProfile>();
let addAfterSave = false;

watch(
  () => props.visible,
  (visible) => {
    if (visible) {
      form.value = createDefaultUserProfileConfig();
      failure.value = createdId.value = "";
      assetProfile.value = undefined;
      addAfterSave = false;
    }
  }
);

function updateForm(value: UserProfileEditData) {
  form.value = value;
}
function close() {
  if (!busy.value) emit("update:visible", false);
}
function finishCreation() {
  emit("created", createdId.value);
  close();
}
async function save(addImages: boolean) {
  const { name, content, ...settings } = form.value;
  if (busy.value || !name.trim()) return;
  busy.value = true;
  failure.value = "";
  addAfterSave ||= addImages;
  try {
    createdId.value ||= await store.createProfile(name.trim(), content.trim(), {
      ...settings,
      displayName: settings.displayName?.trim(),
      icon: settings.icon?.trim() || undefined,
    });
    if (props.activate) await store.selectGlobalProfile(createdId.value);
    if (addAfterSave)
      assetProfile.value = store.getProfileById(createdId.value) ?? undefined;
  } catch (error) {
    failure.value = createdId.value
      ? "档案已创建，切换全局档案失败。请重试或从标题栏选择。"
      : "创建失败，请保留内容并重试。";
    errors.error(error, failure.value);
    return;
  } finally {
    busy.value = false;
  }
  if (!assetProfile.value) finishCreation();
}
</script>

<style scoped>
:global(.profile-create-body) {
  display: flex;
  flex-direction: column;
  padding-top: 0;
}
.create-form {
  flex: 1;
  min-height: 220px;
}

.hint,
.failure {
  font-size: 13px;
  margin: 8px 0 0;
  line-height: 1.6;
}
.hint {
  color: var(--text-color-secondary);
}
.failure {
  color: var(--el-color-danger);
}
</style>
