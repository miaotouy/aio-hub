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
import { openBrowserWindow } from "@/platform/browser";

import { ref, onMounted, onUnmounted, computed, onErrorCaptured } from "vue";
import { ElMessageBox } from "element-plus";
import { listen } from "@/platform/native/events";
import {
  Search,
  Trash2,
  Edit,
  ExternalLink,
  ShieldCheck,
  ShieldAlert,
  BookOpen,
} from "lucide-vue-next";
import { recipeStore, type RecipeProjection } from "../../core/recipe-store";
import type { RecipeMutation } from "@/shared/web-distillery/recipes";
import { useWebDistilleryStore } from "../../stores/store";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import InfoCard from "@/components/common/InfoCard.vue";

const errorHandler = createModuleErrorHandler("web-distillery/recipe-manager");
const store = useWebDistilleryStore();

const recipes = ref<RecipeProjection[]>([]);
const pending = ref<RecipeMutation | null>(null);
const saving = ref(false);
const error = ref("");
let unlisten: (() => void) | undefined;
let mounted = false;
const isLoading = ref(false);
const searchText = ref("");
let readEpoch = 0;

async function loadRecipes() {
  const epoch = ++readEpoch;
  isLoading.value = true;
  try {
    const saved = await recipeStore.getAll();
    if (epoch === readEpoch) {
      recipes.value = saved;
      if (!pending.value) error.value = "";
    }
  } finally {
    if (epoch === readEpoch) isLoading.value = false;
  }
}

function report(cause: unknown) {
  error.value =
    cause instanceof Error
      ? cause.message
      : "站点配方暂时无法读取或保存，请重试";
  errorHandler.handle(cause, { showToUser: false });
}
onMounted(async () => {
  mounted = true;
  try {
    const stop = await listen("distillery-recipes://changed", () => {
      if (!pending.value) void loadRecipes().catch(report);
    });
    if (!mounted) {
      stop();
      return;
    }
    unlisten = stop;
    await loadRecipes();
  } catch (err) {
    report(err);
  }
});
onUnmounted(() => {
  mounted = false;
  unlisten?.();
});
async function reloadRecipes() {
  if (pending.value) {
    try {
      await ElMessageBox.confirm(
        "重新加载会放下当前待确认操作，并读取后台已保存的配方，是否继续？",
        "重新加载配方",
        {
          lockScroll: false,
          confirmButtonText: "重新加载",
          cancelButtonText: "保留操作",
        }
      );
    } catch {
      return;
    }
  }
  try {
    await loadRecipes();
    pending.value = null;
    error.value = "";
  } catch (cause) {
    report(cause);
  }
}
async function submitPending() {
  if (saving.value || !pending.value) return;
  saving.value = true;
  try {
    await recipeStore.mutate(pending.value);
    pending.value = null;
    error.value = "";
    await loadRecipes();
    customMessage.success("配方已更新");
  } catch (cause) {
    report(cause);
  } finally {
    saving.value = false;
  }
}
const filteredRecipes = computed(() => {
  if (!searchText.value) return recipes.value;
  const lower = searchText.value.toLowerCase();
  return recipes.value.filter(
    (r) =>
      r.name.toLowerCase().includes(lower) ||
      r.domain.toLowerCase().includes(lower)
  );
});

async function deleteRecipe(recipe: RecipeProjection) {
  if (pending.value || saving.value) return;
  pending.value = recipeStore.deleteCommand(recipe.id, recipe.revision);
  await submitPending();
}
async function toggleRecipeStatus(recipe: RecipeProjection) {
  if (pending.value || saving.value) return;
  pending.value = recipeStore.saveCommand(
    { ...recipe, disabled: !recipe.disabled },
    recipe.revision
  );
  await submitPending();
}
async function editRecipe(recipe: RecipeProjection) {
  if (store.isDraftDirty || store.recipePendingMutation) {
    try {
      await ElMessageBox.confirm(
        "打开所选配方会替换当前交互编辑草稿和待确认保存，是否继续？",
        "编辑配方",
        {
          lockScroll: false,
          confirmButtonText: "打开配方",
          cancelButtonText: "保留草稿",
        }
      );
    } catch {
      return;
    }
  }
  store.setCurrentRecipe(recipe, recipe.revision);
  store.switchToInteractive();
  customMessage.info("已打开配方：" + recipe.name);
}
function openExternal(url: string) {
  openBrowserWindow(url, "_blank");
}

function formatDate(dateStr: string) {
  try {
    return dateStr ? new Date(dateStr).toLocaleDateString() : "—";
  } catch {
    return dateStr;
  }
}

// 捕获子组件错误
onErrorCaptured((err) => {
  errorHandler.error(err, "组件运行出错");
  return false;
});
</script>

<template>
  <div class="recipe-manager">
    <div class="manager-header">
      <div class="header-content">
        <h2>站点配方库</h2>
        <p>管理已保存的自动化提取规则与动作序列</p>
      </div>
      <div class="search-bar">
        <el-input
          v-model="searchText"
          placeholder="搜索域名或配方名称..."
          clearable
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>
        <el-button
          :loading="isLoading"
          :disabled="saving"
          @click="reloadRecipes"
          >刷新</el-button
        >
      </div>
    </div>

    <div v-if="error || pending" class="operation-status" role="status">
      <span>{{ error || "正在保存配方…" }}</span>
      <el-button v-if="pending" :loading="saving" @click="submitPending"
        >重试操作</el-button
      >
      <el-button :disabled="saving || isLoading" @click="reloadRecipes"
        >重新加载</el-button
      >
    </div>
    <div class="manager-body" v-loading="isLoading">
      <div v-if="filteredRecipes.length === 0" class="empty-state">
        <div class="empty-icon">📂</div>
        <h3>暂无配方</h3>
        <p>在"交互配方"页面即可创建配方</p>
      </div>

      <div v-else class="recipe-grid">
        <InfoCard
          v-for="recipe in filteredRecipes"
          :key="recipe.id"
          class="recipe-card"
          :class="{ 'is-disabled': recipe.disabled }"
        >
          <template #header>
            <div class="card-header">
              <div class="header-left">
                <BookOpen :size="16" class="recipe-icon" />
                <span class="recipe-name">{{ recipe.name }}</span>
              </div>
              <div class="header-right">
                <el-tag
                  v-if="recipe.id.startsWith('builtin-')"
                  size="small"
                  effect="dark"
                  type="info"
                  >内置</el-tag
                >
                <el-tag v-else size="small" effect="plain" type="success"
                  >用户</el-tag
                >
              </div>
            </div>
          </template>

          <div class="recipe-info">
            <div class="info-row">
              <span class="info-label">域名</span>
              <span class="info-value">{{ recipe.domain }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">动作数</span>
              <span class="info-value">{{ recipe.actions?.length || 0 }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">更新时间</span>
              <span class="info-value">{{ formatDate(recipe.updatedAt) }}</span>
            </div>
          </div>

          <div class="card-actions">
            <el-button-group>
              <el-tooltip
                :content="recipe.disabled ? '启用' : '禁用'"
                placement="top"
                :show-after="500"
              >
                <el-button
                  size="small"
                  :disabled="saving || !!pending"
                  :aria-label="recipe.disabled ? '启用配方' : '禁用配方'"
                  @click="toggleRecipeStatus(recipe)"
                >
                  <component
                    :is="recipe.disabled ? ShieldAlert : ShieldCheck"
                    :size="14"
                  />
                </el-button>
              </el-tooltip>
              <el-tooltip content="编辑配方" placement="top" :show-after="500">
                <el-button
                  size="small"
                  :disabled="saving || !!pending"
                  aria-label="编辑配方"
                  @click="editRecipe(recipe)"
                >
                  <Edit :size="14" />
                </el-button>
              </el-tooltip>
              <el-tooltip
                v-if="!recipe.id.startsWith('builtin-')"
                content="删除配方"
                placement="top"
                :show-after="500"
              >
                <el-button
                  size="small"
                  type="danger"
                  :disabled="saving || !!pending"
                  aria-label="删除配方"
                  @click="deleteRecipe(recipe)"
                >
                  <Trash2 :size="14" />
                </el-button>
              </el-tooltip>
            </el-button-group>
            <el-button
              size="small"
              text
              aria-label="打开站点"
              @click="openExternal(`https://${recipe.domain}`)"
            >
              <ExternalLink :size="14" />
            </el-button>
          </div>
        </InfoCard>
      </div>
    </div>
  </div>
</template>

<style scoped>
.operation-status {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  color: var(--text-secondary);
}
.recipe-manager {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.manager-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 20px;
  background: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
}

.header-content h2 {
  margin: 0 0 4px 0;
  font-size: 18px;
  color: var(--text-color);
}

.header-content p {
  margin: 0;
  font-size: 13px;
  color: var(--text-color-light);
}

.search-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 380px;
}

.manager-body {
  flex: 1;
  padding: 20px;
  overflow-y: auto;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 300px;
  color: var(--text-color-light);
}

.empty-icon {
  font-size: 48px;
  margin-bottom: 16px;
  opacity: 0.5;
}

.recipe-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 20px;
}

.recipe-card {
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
}

.recipe-card:hover {
  border-color: var(--el-color-primary);
}

.recipe-card.is-disabled {
  opacity: 0.6;
  filter: grayscale(0.5);
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow: hidden;
}

.recipe-icon {
  color: var(--primary-color);
  flex-shrink: 0;
}

.recipe-name {
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.recipe-info {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.info-row {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
}

.info-label {
  color: var(--text-color-light);
}

.info-value {
  color: var(--text-color);
  font-family: var(--font-family-mono);
}

.card-actions {
  margin-top: 16px;
  padding-top: 12px;
  border-top: var(--border-width) solid var(--border-color);
  display: flex;
  justify-content: space-between;
  align-items: center;
}
</style>
