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
import { Delete, Switch } from "@element-plus/icons-vue";
import type { PluginProxy } from "@/services/plugin-types";
import PluginSettingsPanel from "./PluginSettingsPanel.vue";
import { pluginStatus } from "../plugin-status";
import Avatar from "@/components/common/Avatar.vue";
import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
import { readTextFile, exists } from "@/platform/native/fs";
import { path } from "@/platform/native/sdk";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const errorHandler = createModuleErrorHandler("PluginDetailPanel");

// Markdown 渲染器
const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: true,
});

// Props
interface Props {
  plugin: PluginProxy | null;
  initialTab?: string;
}

const props = defineProps<Props>();

// Emits
const emit = defineEmits<{
  toggle: [];
  uninstall: [];
}>();

// 内部 tab 状态
const activeContentTab = ref("detail");

// README 内容
const readmeHtml = ref<string>("");
const loadingReadme = ref(false);
const readmeError = ref<string | null>(null);

// 计算属性：插件类型显示文本
const pluginTypeText = computed(() => {
  if (!props.plugin) return "";
  return { javascript: "JavaScript", native: "Native", sidecar: "Sidecar" }[
    props.plugin.manifest.type
  ];
});

// 计算属性：插件状态文本
const status = computed(() =>
  props.plugin ? pluginStatus(props.plugin) : undefined
);
const desiredEnabled = computed(
  () => props.plugin?.desiredEnabled ?? props.plugin?.enabled
);

// The selected model keeps its identity across snapshots; reload only on source changes.
async function readReadme(plugin: PluginProxy): Promise<string> {
  let content: string;
  if (plugin.devMode) {
    const source = "/" + plugin.installPath.replace(/^\/+/, "") + "/README.md";
    const response = await fetch(source);
    if (response.status === 404)
      return '<p class="no-readme">此插件暂无 README 文档</p>';
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    content = await response.text();
    if (
      response.headers.get("content-type")?.includes("text/html") ||
      /^\s*<!doctype|^\s*<html/i.test(content)
    )
      return '<p class="no-readme">此插件暂无 README 文档</p>';
  } else {
    const source = await path.join(plugin.installPath, "README.md");
    if (!(await exists(source)))
      return '<p class="no-readme">此插件暂无 README 文档</p>';
    content = await readTextFile(source);
  }
  return DOMPurify.sanitize(md.render(content));
}
watch(
  () => [
    props.plugin?.id,
    props.plugin?.manifestRevision,
    props.plugin?.installPath,
  ],
  async (_source, _previous, onCleanup) => {
    let current = true;
    onCleanup(() => {
      current = false;
    });
    const plugin = props.plugin;
    readmeHtml.value = "";
    readmeError.value = null;
    loadingReadme.value = !!plugin;
    if (!plugin) return;
    if (
      activeContentTab.value === "settings" &&
      !plugin.manifest.settingsSchema
    )
      activeContentTab.value = "detail";
    try {
      const html = await readReadme(plugin);
      if (current) readmeHtml.value = html;
    } catch (error) {
      if (current) {
        errorHandler.handle(error as Error, {
          userMessage: "读取插件说明失败",
          showToUser: false,
        });
        readmeError.value = "说明文件暂时无法读取，请检查插件文件后刷新";
      }
    } finally {
      if (current) loadingReadme.value = false;
    }
  },
  { immediate: true }
);

// 监听 initialTab 变化
watch(
  () => props.initialTab,
  (newTab) => {
    if (newTab) {
      // 如果是设置 tab，但插件没有设置项，则忽略
      if (newTab === "settings" && !props.plugin?.manifest.settingsSchema) {
        activeContentTab.value = "detail";
      } else {
        activeContentTab.value = newTab;
      }
    }
  },
  { immediate: true }
);
</script>

<template>
  <div class="plugin-detail-panel">
    <!-- 空状态 -->
    <div v-if="!plugin" class="empty-state">
      <el-empty description="请选择一个插件以查看详情" :image-size="100" />
    </div>

    <!-- 插件详情 -->
    <div v-else class="detail-container">
      <!-- 顶部：插件头部信息 -->
      <div class="header-section">
        <div class="plugin-header">
          <Avatar
            :src="plugin.iconUrl || plugin.manifest.icon || '📦'"
            :size="64"
            :alt="plugin.name"
            shape="square"
            :radius="12"
          />
          <div class="plugin-info">
            <div class="title-row">
              <h1 class="plugin-name">{{ plugin.name }}</h1>
              <div class="badges">
                <el-tag :type="status?.type" size="small">
                  {{ status?.text }}
                </el-tag>
                <el-tag
                  :type="
                    plugin.manifest.type === 'javascript'
                      ? 'primary'
                      : 'warning'
                  "
                  size="small"
                  effect="plain"
                >
                  {{ pluginTypeText }}
                </el-tag>
                <el-tag
                  v-if="plugin.devMode"
                  type="info"
                  size="small"
                  effect="plain"
                >
                  开发模式
                </el-tag>
              </div>
            </div>
            <div class="meta-row">
              <span class="author">{{ plugin.manifest.author }}</span>
              <span class="separator">·</span>
              <span class="version">v{{ plugin.manifest.version }}</span>
            </div>
            <p class="description">{{ plugin.description }}</p>
            <p v-if="plugin.runtimeMessage" role="status">
              {{ plugin.runtimeMessage }}
            </p>
          </div>
        </div>

        <!-- 操作按钮 -->
        <div class="action-bar">
          <el-button
            :type="desiredEnabled ? 'default' : 'primary'"
            :loading="plugin.changing"
            :disabled="plugin.changing"
            :icon="Switch"
            @click="emit('toggle')"
          >
            {{ desiredEnabled ? "停用插件" : "启用插件" }}
          </el-button>

          <el-tooltip
            v-if="plugin.devMode"
            content="开发模式插件无法卸载，请手动删除源码目录"
            placement="top"
          >
            <el-button :icon="Delete" type="danger" disabled>
              卸载插件
            </el-button>
          </el-tooltip>
          <el-button
            v-else
            :icon="Delete"
            type="danger"
            @click="emit('uninstall')"
          >
            卸载插件
          </el-button>
        </div>
      </div>

      <!-- 内容切换区域 -->
      <el-tabs v-model="activeContentTab" class="content-tabs">
        <!-- 详情 Tab -->
        <el-tab-pane label="详情" name="detail">
          <div class="content-section">
            <div class="main-content">
              <!-- README -->
              <div class="readme-area">
                <div v-if="loadingReadme" class="loading-state">
                  <el-icon class="is-loading"><i class="ep-loading" /></el-icon>
                  <span>加载 README...</span>
                </div>
                <p v-else-if="readmeError" role="alert">{{ readmeError }}</p>
                <div
                  v-else
                  class="readme-content markdown-body"
                  v-html="readmeHtml"
                ></div>
              </div>
            </div>

            <details class="developer-info">
              <summary>开发诊断</summary>
              <dl class="info-list">
                <div class="info-item">
                  <dt class="label">插件 ID</dt>
                  <dd class="value">{{ plugin.id }}</dd>
                </div>
                <div class="info-item">
                  <dt class="label">主机版本</dt>
                  <dd class="value">{{ plugin.manifest.host.appVersion }}</dd>
                </div>
                <div class="info-item">
                  <dt class="label">
                    {{ plugin.devMode ? "源码路径" : "安装路径" }}
                  </dt>
                  <dd class="value path">{{ plugin.installPath }}</dd>
                </div>
              </dl>
            </details>
          </div>
        </el-tab-pane>

        <!-- 设置 Tab -->
        <el-tab-pane
          v-if="plugin.manifest.settingsSchema"
          label="设置"
          name="settings"
        >
          <div class="settings-panel-container">
            <PluginSettingsPanel :plugin="plugin" />
          </div>
        </el-tab-pane>
      </el-tabs>
    </div>
  </div>
</template>

<style scoped>
.plugin-detail-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
  /* 启用容器查询 */
  container-type: inline-size;
  container-name: detail-panel;
  backdrop-filter: blur(var(--ui-blur));
}

/* ========== Tab 样式 ========== */
.content-tabs {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-height: 0;
}

.content-tabs :deep(.el-tabs__header) {
  padding: 0 32px;
  margin-bottom: 0;
  flex-shrink: 0;
}

.content-tabs :deep(.el-tabs__content) {
  flex: 1;
  overflow: hidden;
}

.content-tabs :deep(.el-tab-pane) {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.settings-panel-container {
  flex: 1;
  overflow-y: auto;
  padding: 24px 32px;
}

.empty-state {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
}

.detail-container {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* ========== 顶部区域 ========== */
.header-section {
  flex-shrink: 0;
  border-bottom: var(--border-width) solid var(--border-color);
}

.plugin-header {
  display: flex;
  gap: 20px;
  padding: 24px 32px 20px;
}

.plugin-info {
  flex: 1;
  min-width: 0;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

.plugin-name {
  font-size: 24px;
  font-weight: 600;
  color: var(--text-color);
  margin: 0;
  line-height: 1.2;
}

.badges {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}

.meta-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-color-secondary);
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.author {
  font-weight: 500;
}

.separator {
  color: var(--border-color);
}

.version,
.plugin-id {
  font-family: "Consolas", "Monaco", monospace;
}

.tags-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}

.tags-row .tag-item {
  font-size: 11px;
  padding: 0 8px;
  height: 20px;
  line-height: 20px;
}

.description {
  font-size: 14px;
  color: var(--text-color);
  line-height: 1.5;
  margin: 0;
}

.action-bar {
  display: flex;
  gap: 8px;
  padding: 0 32px 20px;
  flex-wrap: wrap;
}

/* ========== 主内容区域 ========== */
.content-section {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-height: 0;
}

.main-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  min-width: 0;
}

.readme-area {
  padding: 32px;
  max-width: 900px;
  margin: 0 auto;
}

.loading-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 60px 20px;
  color: var(--text-color-secondary);
}

/* ========== README 样式 ========== */
.readme-content.markdown-body {
  color: var(--text-color);
  font-size: 14px;
  line-height: 1.6;
  background-color: transparent;
}

.readme-content :deep(h1),
.readme-content :deep(h2),
.readme-content :deep(h3),
.readme-content :deep(h4),
.readme-content :deep(h5),
.readme-content :deep(h6) {
  color: var(--text-color);
}

.readme-content :deep(h1) {
  font-size: 2em;
  font-weight: 600;
  border-bottom: var(--border-width) solid var(--border-color);
  padding-bottom: 0.3em;
  margin-top: 24px;
  margin-bottom: 16px;
}

.readme-content :deep(h2) {
  font-size: 1.5em;
  font-weight: 600;
  border-bottom: var(--border-width) solid var(--border-color);
  padding-bottom: 0.3em;
  margin-top: 24px;
  margin-bottom: 16px;
}

.readme-content :deep(h3) {
  font-size: 1.25em;
  font-weight: 600;
  margin-top: 24px;
  margin-bottom: 16px;
}

.readme-content :deep(h4),
.readme-content :deep(h5),
.readme-content :deep(h6) {
  font-weight: 600;
  margin-top: 24px;
  margin-bottom: 16px;
}

.readme-content :deep(p) {
  margin-top: 0;
  margin-bottom: 16px;
  color: var(--text-color);
}

.readme-content :deep(a) {
  color: var(--primary-color);
  text-decoration: none;
}

.readme-content :deep(a:hover) {
  text-decoration: underline;
}

.readme-content :deep(code) {
  background-color: rgba(127, 127, 127, 0.15);
  border-radius: 3px;
  padding: 2px 6px;
  font-size: 0.9em;
  font-family: "Consolas", "Monaco", monospace;
  color: var(--text-color);
}

.readme-content :deep(pre) {
  background-color: rgba(0, 0, 0, 0.2);
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  padding: 16px;
  overflow-x: auto;
  margin-bottom: 16px;
}

.readme-content :deep(pre code) {
  background-color: transparent;
  padding: 0;
  color: inherit;
}

.readme-content :deep(ul),
.readme-content :deep(ol) {
  padding-left: 2em;
  margin-top: 0;
  margin-bottom: 16px;
}

.readme-content :deep(li) {
  margin-bottom: 4px;
  color: var(--text-color);
}

.readme-content :deep(blockquote) {
  border: none;
  border-left: 3px solid
    color-mix(in srgb, var(--primary-color) 65%, transparent);
  color: var(--text-color-light);
  margin: 0 0 16px 0;
  background-color: color-mix(in srgb, var(--text-color) 4%, transparent);
  padding: 8px 16px;
  border-radius: 0 4px 4px 0;
}

.readme-content :deep(table) {
  border-collapse: collapse;
  width: 100%;
  margin-bottom: 16px;
}

.readme-content :deep(table th),
.readme-content :deep(table td) {
  border: var(--border-width) solid var(--border-color);
  padding: 6px 13px;
}

.readme-content :deep(table th) {
  font-weight: 600;
  background-color: rgba(127, 127, 127, 0.1);
}

.readme-content :deep(table td) {
  background-color: rgba(127, 127, 127, 0.03);
}

.readme-content :deep(hr) {
  border: none;
  border-top: var(--border-width) solid var(--border-color);
  margin: 24px 0;
}

.readme-content :deep(img) {
  max-width: 100%;
  height: auto;
  border-radius: 4px;
}

.readme-content :deep(.no-readme),
.readme-content :deep(.readme-error) {
  color: var(--text-color-secondary);
  font-style: italic;
  text-align: center;
  padding: 40px 20px;
}

/* Technical context stays available without taking over the reading pane. */
.developer-info {
  flex-shrink: 0;
  max-height: 45%;
  overflow: auto;
  padding: 16px 24px;
  border-top: var(--border-width) solid var(--border-color);
}
.developer-info summary {
  cursor: pointer;
  color: var(--text-color-secondary);
}
.developer-info dd {
  margin: 0;
}
.info-list {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.info-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.info-item .label {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-color-secondary);
  text-transform: uppercase;
  letter-spacing: 0.3px;
}

.info-item .value {
  font-size: 13px;
  color: var(--text-color);
  word-break: break-word;
}

.info-item .value.path {
  font-size: 11px;
  font-family: "Consolas", "Monaco", monospace;
  color: var(--text-color-secondary);
  word-break: break-all;
}

.tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.info-tag-item {
  font-size: 10px;
  padding: 0 6px;
  height: 18px;
  line-height: 18px;
}

/* ========== 滚动条样式 ========== */
.main-content::-webkit-scrollbar {
  width: 6px;
}

.main-content::-webkit-scrollbar-track {
  background: transparent;
}

.main-content::-webkit-scrollbar-thumb {
  background: var(--border-color);
  border-radius: 3px;
}

.main-content::-webkit-scrollbar-thumb:hover {
  background: var(--text-color-secondary);
}

:deep(.el-button) {
  margin-left: 0px;
}

/* ========== 响应式设计 - 使用容器查询 ========== */
/* 中等宽度：缩小侧边栏 */
@container detail-panel (max-width: 1200px) {
  .readme-area {
    padding: 24px;
    max-width: 800px;
  }
}

/* 较小宽度：切换为垂直布局 */
@container detail-panel (max-width: 700px) {
  .content-section {
    flex-direction: column;
  }

  .main-content {
    order: 2; /* README 在下面 */
  }

  .readme-area {
    padding: 24px;
    max-width: 100%;
  }

  .plugin-header {
    padding: 20px 24px 16px;
  }

  .action-bar {
    padding: 0 24px 16px;
  }
}

/* 更小宽度：进一步优化间距 */
@container detail-panel (max-width: 700px) {
  .readme-area {
    padding: 20px;
  }
}

/* 极小宽度：简化头部布局 */
@container detail-panel (max-width: 400px) {
  .plugin-header {
    flex-direction: column;
    gap: 16px;
  }

  .plugin-name {
    font-size: 20px;
  }

  .action-bar {
    flex-direction: column;
  }

  .action-bar .el-button {
    width: 100%;
  }
}
</style>
