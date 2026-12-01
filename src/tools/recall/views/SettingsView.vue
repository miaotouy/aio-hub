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
import { ref, onMounted, onBeforeUnmount, watch, computed } from "vue";
import { FileDown, RotateCcw, Search, ShieldAlert } from "lucide-vue-next";
import { invoke } from "@/platform/native/core";
import { save } from "@/platform/native/dialog";
import { writeTextFile } from "@/platform/native/fs";
import { ElMessageBox } from "element-plus";
import { useRecallCollectionStore } from "../stores/recallCollectionStore";
import { useRecallIndexer } from "../composables/useRecallIndexer";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { WorkspaceConfig } from "../../../shared/recall/types/recall-collection";
import { createRecallWorkspaceDraft } from "../composables/workspaceDraft";
import { DEFAULT_WORKSPACE_CONFIG } from "../../../shared/recall/defaults";

interface RecallMigrationReport {
  sourcePath: string;
  legacyDataPath: string;
  sourceFingerprint: string;
  mainStatus: string;
  vectorStatus: string;
  sourceCollections: number;
  migratedCollections: number;
  sourceEntries: number;
  migratedEntries: number;
  skippedEntries: number;
  sourceVectors: number;
  migratedVectors: number;
  pendingVectors: number;
  sourceVectorModels: number;
  migratedVectorModels: number;
  tagVectorCount: number;
  recoveryInstructions: string[];
  issues: Array<{ path: string; message: string }>;
}

const store = useRecallCollectionStore();
const { detectDimension } = useRecallIndexer();
const editor = createRecallWorkspaceDraft(async (config, revision) => {
  const receipt = await store.applyWorkspaceConfig(config, revision);
  return {
    config: store.config,
    revision: store.workspace!.revision,
    acceptedRevision: receipt.acceptedRevision,
  };
});
const {
  config: draftConfig,
  saving: settingsSaving,
  error: settingsError,
  dirty: settingsDirty,
} = editor;
watch(
  () => store.workspace,
  (workspace) => {
    if (workspace)
      editor.observe({
        config: workspace.config,
        revision: workspace.revision,
      });
  },
  { immediate: true }
);
let saveTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void saveDraft();
  }, 300);
}
async function saveDraft() {
  clearTimeout(saveTimer);
  if (settingsSaving.value) return false;
  const accepted = await editor.save();
  if (settingsDirty.value && !settingsError.value) scheduleSave();
  return accepted;
}
onBeforeUnmount(() => clearTimeout(saveTimer));
async function reloadSettings() {
  clearTimeout(saveTimer);
  if (settingsDirty.value) {
    try {
      await ElMessageBox.confirm(
        "重新加载会替换当前未保存的编辑，是否继续？",
        "重新加载设置",
        {
          lockScroll: false,
          confirmButtonText: "重新加载",
          cancelButtonText: "保留编辑",
        }
      );
    } catch {
      return;
    }
  }
  try {
    await store.refreshWorkspace();
    if (store.workspace)
      editor.reset({
        config: store.config,
        revision: store.workspace.revision,
      });
  } catch (error) {
    errorHandler.error(error, "重新加载思绪集设置失败");
  }
}
const errorHandler = createModuleErrorHandler("recall/settings");
const legacyReport = ref<RecallMigrationReport | null>(null);
const legacyLoading = ref(false);

const activeCollapse = ref<string[]>([]);
const searchQuery = ref("");

// 缓存用户手动调整的折叠状态，便于清空搜索后恢复
const userActiveCollapse = ref<string[]>([]);

// 监听配置变化，初始化折叠状态
watch(
  () => store.settingsConfig,
  (newConfig) => {
    if (activeCollapse.value.length === 0 && newConfig.length > 0) {
      const allTitles = newConfig.map((s: any) => s.title);
      activeCollapse.value = allTitles;
      userActiveCollapse.value = [...allTitles];
    }
  },
  { immediate: true }
);

// 核心搜索过滤逻辑
const filteredSettingsConfig = computed(() => {
  const query = searchQuery.value.trim().toLowerCase();
  if (!query) return store.settingsConfig;

  return store.settingsConfig
    .map((section: any) => {
      const matchedItems = section.items
        .filter((item: any) => {
          const label = (item.label || "").toLowerCase();
          const hint = (item.hint || "").toLowerCase();
          const keywords = (item.keywords || "").toLowerCase();
          return (
            label.includes(query) ||
            hint.includes(query) ||
            keywords.includes(query)
          );
        })
        // 搜索时去掉折叠分组，让命中的高级参数直接平铺展示
        .map((item: any) => {
          if (item.groupCollapsible) {
            const { groupCollapsible: _omit, ...rest } = item;
            return rest;
          }
          return item;
        });

      return { ...section, items: matchedItems };
    })
    .filter((section: any) => section.items.length > 0);
});

// 监听折叠面板的手动切换（仅非搜索状态记录）
const handleCollapseChange = (val: any) => {
  if (!searchQuery.value.trim()) {
    userActiveCollapse.value = Array.isArray(val) ? val : [val];
  }
};

// 搜索词变化时，自动展开匹配分类；清空时恢复用户折叠状态
watch(searchQuery, (newQuery) => {
  if (newQuery.trim()) {
    activeCollapse.value = filteredSettingsConfig.value.map(
      (s: any) => s.title
    );
  } else {
    activeCollapse.value = [...userActiveCollapse.value];
  }
});

const handleUpdate = async (newConfig: WorkspaceConfig) => {
  const expectedRevision = editor.revision.value;
  const previousModel = draftConfig.value.defaultEmbeddingModel?.trim() ?? "";
  const nextModel = newConfig.defaultEmbeddingModel?.trim() ?? "";
  const modelChanged = previousModel !== nextModel;
  if (modelChanged) clearTimeout(saveTimer);
  if (modelChanged && previousModel) {
    try {
      await ElMessageBox.confirm(
        nextModel
          ? "切换后综合召回会立即使用新模型。原模型向量会保留，但新模型的条目与标签覆盖率需要重新确认。"
          : "清除活动 Embedding 模型后，综合召回将无法运行，直到重新选择模型。",
        "确认切换 Recall 活动模型",
        {
          type: "warning",
          confirmButtonText: "确认切换",
          cancelButtonText: "取消",
          lockScroll: false,
        }
      );
    } catch {
      return;
    }
  }

  editor.update(newConfig);
  editor.revision.value = expectedRevision;
  if (modelChanged) {
    if (await saveDraft()) customMessage.success("Recall 活动模型已切换");
  } else scheduleSave();
};

const handleAction = (action: string) => {
  if (action === "detectDimension") {
    if (settingsDirty.value) {
      customMessage.warning("请先保存当前编辑或重新加载设置");
      return;
    }
    void detectDimension();
  }
};

const handleReset = async () => {
  clearTimeout(saveTimer);
  const expectedRevision = editor.revision.value;
  try {
    await ElMessageBox.confirm(
      "确定要将思绪集全局设置重置为默认值吗？此操作不可撤销。",
      "重置确认",
      {
        confirmButtonText: "确定重置",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
    editor.update(structuredClone(DEFAULT_WORKSPACE_CONFIG));
    editor.revision.value = expectedRevision;
    if (await saveDraft()) customMessage.success("设置已重置为默认值");
  } catch {
    // 用户取消
  }
};

async function loadLegacyStatus() {
  legacyLoading.value = true;
  try {
    legacyReport.value = await invoke<RecallMigrationReport | null>(
      "recall_inspect_legacy_migration"
    );
  } catch (error) {
    errorHandler.error(error, "读取旧 Recall 迁移状态失败");
  } finally {
    legacyLoading.value = false;
  }
}

async function exportMigrationReport() {
  if (!legacyReport.value) return;
  try {
    const target = await save({
      title: "导出 Recall 迁移报告",
      defaultPath: "recall-migration-report.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!target) return;
    await writeTextFile(target, JSON.stringify(legacyReport.value, null, 2));
    customMessage.success("迁移报告已导出");
  } catch (error) {
    errorHandler.error(error, "导出迁移报告失败");
  }
}

async function confirmLegacyCleanup() {
  const report = legacyReport.value;
  if (!report) return;
  try {
    await ElMessageBox.confirm(
      "只会清理旧 bases、vectors、tag_pool 子目录。新 Knowledge 资料库不会被删除。",
      "确认清理旧 Recall 数据",
      {
        type: "warning",
        confirmButtonText: "继续验证",
        cancelButtonText: "取消",
        lockScroll: false,
      }
    );
    await ElMessageBox.prompt("输入 DELETE 确认清理", "最终确认", {
      confirmButtonText: "清理旧目录",
      cancelButtonText: "取消",
      inputPattern: /^DELETE$/,
      inputErrorMessage: "必须输入 DELETE",
      lockScroll: false,
    });
    const removed = await invoke<string[]>("recall_confirm_legacy_cleanup", {
      sourceFingerprint: report.sourceFingerprint,
      confirmed: true,
    });
    legacyReport.value = null;
    customMessage.success(`已清理 ${removed.length} 个旧目录`);
  } catch (error) {
    if (error === "cancel" || error === "close") return;
    errorHandler.error(error, "清理旧 Recall 目录失败");
  }
}

onMounted(() => {
  store.loadBases();
  void loadLegacyStatus();
});
</script>

<template>
  <div class="settings-view">
    <el-form :model="draftConfig" label-position="top" class="settings-form">
      <div class="settings-header">
        <div class="header-info">
          <h3 class="header-title">思绪集全局配置</h3>
          <p class="header-desc">配置向量化模型、索引策略及存储参数</p>
        </div>
        <el-button
          :icon="RotateCcw"
          :disabled="settingsSaving"
          @click="handleReset"
          plain
          type="danger"
        >
          一键重置
        </el-button>
      </div>

      <el-alert
        v-if="settingsError || store.workspaceError"
        :title="settingsError || store.workspaceError"
        type="error"
        :closable="false"
        show-icon
      />
      <div class="settings-recovery">
        <el-button
          v-if="settingsDirty"
          :loading="settingsSaving"
          @click="saveDraft()"
          >{{ settingsError ? "重试保存" : "保存" }}</el-button
        >
        <el-button :disabled="settingsSaving" @click="reloadSettings"
          >重新加载</el-button
        >
      </div>

      <!-- 搜索栏 -->
      <el-input
        v-model="searchQuery"
        class="settings-search"
        placeholder="搜索设置项（支持名称、描述或关键字，如 embedding、维度、重试）"
        clearable
        :prefix-icon="Search"
      />

      <el-collapse
        v-if="filteredSettingsConfig.length > 0"
        v-model="activeCollapse"
        @change="handleCollapseChange"
      >
        <el-collapse-item
          v-for="section in filteredSettingsConfig"
          :key="section.title"
          :name="section.title"
        >
          <template #title>
            <div class="collapse-title">
              <el-icon><component :is="section.icon" /></el-icon>
              <span>{{ section.title }}</span>
              <el-tag
                v-if="searchQuery.trim()"
                size="small"
                type="info"
                class="match-tag"
              >
                {{ section.items.length }} 项匹配
              </el-tag>
            </div>
          </template>
          <div class="section-content">
            <SettingListRenderer
              :items="section.items"
              :settings="draftConfig"
              @update:settings="handleUpdate"
              @action="handleAction"
            />
          </div>
        </el-collapse-item>
      </el-collapse>

      <!-- 搜索无结果空状态 -->
      <el-empty
        v-else
        class="empty-state"
        description="未找到相关设置项，换个关键词试试吧"
        :image-size="100"
      />

      <section v-if="legacyReport" class="migration-panel">
        <header>
          <div>
            <h3>旧 Recall 迁移</h3>
            <p :title="legacyReport.legacyDataPath">
              {{ legacyReport.legacyDataPath }}
            </p>
          </div>
          <div class="migration-actions">
            <el-button :icon="FileDown" @click="exportMigrationReport">
              导出报告
            </el-button>
            <el-button
              type="danger"
              :icon="ShieldAlert"
              :disabled="
                legacyReport.mainStatus !== 'completed' ||
                legacyReport.vectorStatus !== 'completed' ||
                legacyReport.pendingVectors > 0 ||
                legacyReport.issues.length > 0
              "
              @click="confirmLegacyCleanup"
            >
              确认清理
            </el-button>
          </div>
        </header>
        <div class="migration-status">
          <span>
            主数据
            <el-tag
              size="small"
              :type="
                legacyReport.mainStatus === 'completed' ? 'success' : 'warning'
              "
            >
              {{ legacyReport.mainStatus }}
            </el-tag>
          </span>
          <span>
            向量
            <el-tag
              size="small"
              :type="
                legacyReport.vectorStatus === 'completed'
                  ? 'success'
                  : 'warning'
              "
            >
              {{ legacyReport.vectorStatus }}
            </el-tag>
          </span>
          <span>
            集合 {{ legacyReport.migratedCollections }} /
            {{ legacyReport.sourceCollections }}
          </span>
          <span>
            条目 {{ legacyReport.migratedEntries }} /
            {{ legacyReport.sourceEntries }}
          </span>
          <span>待重建向量 {{ legacyReport.pendingVectors }}</span>
          <span>问题 {{ legacyReport.issues.length }}</span>
        </div>
      </section>
    </el-form>
  </div>
</template>

<style scoped>
.settings-view {
  height: 100%;
  overflow-y: auto;
  background-color: transparent;
  box-sizing: border-box;
}

.settings-form {
  max-width: 800px;
  margin: 0 auto;
  padding: 24px;
  padding-bottom: 48px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.settings-header {
  border-radius: 8px;
  padding: 16px;
  backdrop-filter: blur(var(--ui-blur));
  background-color: var(--card-bg);
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  padding-bottom: 16px;
  border-bottom: var(--border-width) solid var(--border-color);
}

.header-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.header-desc {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.settings-search :deep(.el-input__wrapper) {
  background-color: var(--input-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 8px;
  box-shadow: none;
  border: var(--border-width) solid var(--border-color);
}

.settings-search :deep(.el-input__wrapper.is-focus) {
  border-color: var(--el-color-primary);
}

.collapse-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  font-weight: 600;
  width: 100%;
}

.match-tag {
  margin-left: auto;
  margin-right: 12px;
}

.section-content {
  padding: 12px 8px;
}

.empty-state {
  padding: 40px 0;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) dashed var(--border-color);
  border-radius: 12px;
}

.migration-panel {
  padding-top: 20px;
  border-top: var(--border-width) solid var(--border-color);
}

.migration-panel header,
.migration-actions,
.migration-status,
.migration-status span {
  display: flex;
  align-items: center;
}

.migration-panel header {
  justify-content: space-between;
  gap: 16px;
}

.migration-panel h3,
.migration-panel p {
  margin: 0;
}

.migration-panel h3 {
  font-size: 15px;
}

.migration-panel p {
  max-width: 440px;
  overflow: hidden;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.migration-actions,
.migration-status {
  gap: 8px;
}

.migration-status {
  flex-wrap: wrap;
  margin-top: 14px;
}

.migration-status span {
  min-height: 28px;
  gap: 6px;
  padding: 2px 8px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  color: var(--el-text-color-regular);
  font-size: 12px;
  background: var(--input-bg);
}

:deep(.el-form-item__label) {
  font-weight: 500;
  padding-bottom: 8px !important;
}

:deep(.el-input-number) {
  width: 100%;
}
.settings-form > :deep(.el-collapse),
.migration-panel {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 8px;
}
</style>
