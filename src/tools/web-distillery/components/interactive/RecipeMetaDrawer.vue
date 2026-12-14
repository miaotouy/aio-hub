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

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { usePageOverlay } from "@/composables/usePageOverlay";
import { ElMessageBox } from "element-plus";
import type {
  RecipeInput,
  RecipeMutation,
} from "@/shared/web-distillery/recipes";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { Save, Info, Cookie } from "lucide-vue-next";
import { useWebDistilleryStore } from "../../stores/store";
import { useCookieCatalog } from "../../composables/useCookieProfiles";
import CookieOperationStatus from "../cookie/CookieOperationStatus.vue";
import { recipeStore } from "../../core/recipe-store";
import { customMessage } from "@/utils/customMessage";

const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits(["update:modelValue", "saved"]);

const store = useWebDistilleryStore();

const visible = computed({
  get: () => props.modelValue,
  set: (val) => emit("update:modelValue", val),
});
const { visible: pageVisible } = usePageOverlay(visible);

// 身份卡片列表
const {
  profiles: allProfiles,
  error: identityError,
  loading: identityLoading,
  refresh: refreshIdentities,
} = useCookieCatalog();
watch(visible, (value) => {
  if (value) void refreshIdentities().catch(() => {});
});

const pending = computed<RecipeMutation | null>({
  get: () => store.recipePendingMutation,
  set: (v) => {
    store.recipePendingMutation = v;
  },
});
const reloading = ref(false);
const saving = ref(false);
const saveError = ref("");
const errors = createModuleErrorHandler("web-distillery/recipe-editor");
watch(
  () => store.recipeDraft,
  () => {
    saveError.value = "";
  }
);
const handleSave = async () => {
  if (!store.recipeDraft || saving.value || reloading.value) return;
  if (
    !pending.value &&
    (!store.recipeDraft.name || !store.recipeDraft.domain)
  ) {
    customMessage.warning("请填写配方名称和域名");
    return;
  }
  const draft = store.recipeDraft;
  saving.value = true;
  try {
    pending.value ??= recipeStore.saveCommand(
      store.recipeDraft as RecipeInput,
      store.recipeDraftRevision
    );
    const command = pending.value;
    const receipt = await recipeStore.mutate(command);
    // Other workspace actions can replace the draft while this request is in flight.
    if (store.recipeDraft !== draft) return;
    store.recipeDraftRevision = receipt.revision;
    pending.value = null;
    saveError.value = "";
    // A pending command is immutable; edits made while its receipt was uncertain stay in the editor.
    let unchanged = false;
    try {
      const current = recipeStore.saveCommand(
        store.recipeDraft as RecipeInput,
        receipt.revision
      );
      unchanged =
        command.type === "save" &&
        current.type === "save" &&
        JSON.stringify(current.recipe) === JSON.stringify(command.recipe);
    } catch {
      /* Incomplete edits made during an uncertain save stay dirty. */
    }
    store.isDraftDirty = !unchanged;
    customMessage.success(
      unchanged ? "配方保存成功" : "先前修改已保存，当前编辑仍待保存"
    );
    if (unchanged) {
      visible.value = false;
      emit("saved");
    }
  } catch (cause) {
    if (store.recipeDraft === draft)
      saveError.value =
        cause instanceof Error ? cause.message : "配方保存失败，请重试";
    errors.handle(cause, { showToUser: false });
  } finally {
    saving.value = false;
  }
};
const handleReload = async () => {
  if (!store.recipeDraft?.id || saving.value) return;
  const draft = store.recipeDraft;
  try {
    await ElMessageBox.confirm(
      "重新加载会替换当前配方草稿，是否继续？",
      "重新加载配方",
      {
        lockScroll: false,
        confirmButtonText: "重新加载",
        cancelButtonText: "保留草稿",
      }
    );
  } catch {
    return;
  }
  if (store.recipeDraft !== draft) return;
  saving.value = true;
  reloading.value = true;
  try {
    const saved = await recipeStore.get(draft.id!);
    if (store.recipeDraft !== draft) return;
    if (!saved) throw Error("配方已删除，请保留当前内容并新建配方");
    store.setCurrentRecipe(saved, saved.revision);
    pending.value = null;
    saveError.value = "";
  } catch (cause) {
    if (store.recipeDraft === draft)
      saveError.value =
        cause instanceof Error ? cause.message : "配方加载失败，请重试";
    errors.handle(cause, { showToUser: false });
  } finally {
    saving.value = false;
    reloading.value = false;
  }
};
const handleSaveAsNew = async () => {
  if (!store.recipeDraft || saving.value) return;
  const draft = store.recipeDraft;
  try {
    await ElMessageBox.confirm(
      "将按当前草稿创建独立配方，是否继续？",
      "另存为新配方",
      {
        lockScroll: false,
        confirmButtonText: "创建配方",
        cancelButtonText: "保留草稿",
      }
    );
  } catch {
    return;
  }
  if (store.recipeDraft !== draft) return;
  pending.value = null;
  store.recipeDraft.id = crypto.randomUUID();
  store.recipeDraftRevision = null;
  store.isDraftDirty = true;
  saveError.value = "";
  await handleSave();
};
</script>

<template>
  <el-drawer
    destroy-on-close
    v-model="pageVisible"
    title="保存配方"
    size="400px"
    direction="rtl"
    append-to-body
  >
    <div class="meta-drawer-content" v-if="store.recipeDraft">
      <div v-if="saveError" class="save-error" role="status">
        {{ saveError }}
        <el-button :disabled="saving" @click="handleReload">重新加载</el-button>
        <el-button :disabled="saving" @click="handleSaveAsNew"
          >另存为新配方</el-button
        >
      </div>
      <CookieOperationStatus
        :error="identityError"
        :pending="false"
        :busy="identityLoading"
        @reload="refreshIdentities().catch(() => {})"
      />
      <el-form label-position="top" :disabled="reloading">
        <el-form-item label="配方名称" required>
          <el-input
            v-model="store.recipeDraft.name"
            @input="store.isDraftDirty = true"
            placeholder="例如：简书文章提取"
          />
        </el-form-item>

        <el-form-item label="目标域名 (Domain)" required>
          <el-input
            v-model="store.recipeDraft.domain"
            @input="store.isDraftDirty = true"
            placeholder="例如：jianshu.com"
          />
        </el-form-item>

        <el-form-item label="路径匹配模式 (Path Pattern)">
          <el-input
            v-model="store.recipeDraft.pathPattern"
            @input="store.isDraftDirty = true"
            placeholder="例如：/p/*"
          />
          <div class="form-tip">支持 Glob 模式，* 匹配所有路径</div>
        </el-form-item>

        <el-form-item label="绑定身份卡片">
          <el-select
            v-model="store.recipeDraft.cookieProfile"
            @change="store.isDraftDirty = true"
            placeholder="不绑定（使用当前激活身份）"
            clearable
            style="width: 100%"
          >
            <el-option
              v-for="profile in allProfiles"
              :key="profile.id"
              :label="`${profile.name} (${profile.domain})`"
              :value="profile.id"
            >
              <div class="profile-option">
                <Cookie :size="12" class="profile-option-icon" />
                <span>{{ profile.name }}</span>
                <span class="profile-option-domain">{{ profile.domain }}</span>
              </div>
            </el-option>
          </el-select>
          <div class="form-tip">
            绑定后，使用此配方蒸馏时将自动携带指定身份的 Cookie
          </div>
        </el-form-item>

        <el-divider>规则摘要</el-divider>

        <div class="summary-stats">
          <div class="stat-item">
            <span class="stat-label">包含规则:</span>
            <span class="stat-value"
              >{{ store.recipeDraft.extractSelectors?.length || 0 }} 条</span
            >
          </div>
          <div class="stat-item">
            <span class="stat-label">排除规则:</span>
            <span class="stat-value"
              >{{ store.recipeDraft.excludeSelectors?.length || 0 }} 条</span
            >
          </div>
          <div class="stat-item">
            <span class="stat-label">动作序列:</span>
            <span class="stat-value"
              >{{ store.recipeDraft.actions?.length || 0 }} 步</span
            >
          </div>
        </div>

        <div class="info-alert">
          <el-icon><Info /></el-icon>
          <span>保存后，此配方将自动应用于匹配的 URL，提升蒸馏效果。</span>
        </div>
      </el-form>
    </div>

    <template #footer>
      <div class="drawer-footer">
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="handleSave">
          <el-icon><Save /></el-icon>
          <span>{{ pending ? "重试保存" : "确认保存" }}</span>
        </el-button>
      </div>
    </template>
  </el-drawer>
</template>

<style scoped>
.save-error {
  color: var(--el-color-danger);
  margin-bottom: 12px;
}
.meta-drawer-content {
  padding: 0 4px;
}

.form-tip {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
}

.summary-stats {
  background-color: var(--sidebar-bg);
  padding: 12px;
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 20px;
}

.stat-item {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
}

.stat-label {
  color: var(--el-text-color-regular);
}

.stat-value {
  font-weight: bold;
  color: var(--el-color-primary);
}

.info-alert {
  display: flex;
  gap: 8px;
  padding: 12px;
  background-color: rgba(var(--el-color-primary-rgb), 0.1);
  border-radius: 6px;
  color: var(--el-color-primary);
  font-size: 12px;
  line-height: 1.4;
}

.drawer-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}

.profile-option {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}

.profile-option-icon {
  color: var(--el-color-warning);
  flex-shrink: 0;
}

.profile-option-domain {
  margin-left: auto;
  font-size: 11px;
  color: var(--el-text-color-secondary);
}
</style>
