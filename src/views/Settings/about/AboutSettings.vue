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

import { computed, ref, onBeforeUnmount, onMounted, markRaw } from "vue";
import { getName, getVersion } from "@/platform/native/app";
import { arch, platform } from "@/platform/native/os";
import { isElectronRuntime, isNativeRuntime } from "@/platform/core/env";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
import { formatDateTime } from "@/utils/time";
import buildTime from "virtual:aiohub-build-time";
import { version as packageVersion } from "../../../../package.json";
import iconUrl from "@/assets/aio-icon-color.svg";
import BaseDialog from "@/components/common/BaseDialog.vue";
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
import { RendererVersion } from "@/shared/rich-text/types";
import { useAppUpdater } from "@/composables/useAppUpdater";
import {
  getUpgradeCenterStatus,
  openReleaseNotesArchive,
  openUpgradeFlowForDebug,
  resumePendingUpgrade,
  subscribeUpgradeCenterStatus,
  type UpgradeFlowDebugMode,
} from "@/flows/upgrade";
import { openRecallMigrationFlowForDebug } from "@/tools/knowledge-base/migration";
import {
  User,
  Link,
  DocumentCopy,
  Star,
  Present,
  HomeFilled,
  Reading,
} from "@element-plus/icons-vue";

// 创建模块错误处理器
const errorHandler = createModuleErrorHandler("AboutSettings");
const iconColor = ref(iconUrl);

// 暴露枚举给模板使用
const rendererVersion = RendererVersion;

// 应用信息
const appInfo = ref({
  name: "AIO Hub",
  version: packageVersion,
});
const showUpdateDialog = ref(false);
const releaseNotesHistoryAvailable = ref(false);
const hasPendingUpgrade = ref(false);
const isOpeningUpgradeFlow = ref(false);
const isDevelopment = import.meta.env.DEV;
const formattedBuildTime = formatDateTime(buildTime, "yyyy-MM-dd HH:mm O");
const platformNames: Partial<Record<ReturnType<typeof platform>, string>> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
};
const runtimeName = isElectronRuntime() ? "Electron" : "Tauri";
const runtimePlatform = isNativeRuntime() ? platform() : null;
const runtimeDetails = runtimePlatform
  ? `${runtimeName} · ${platformNames[runtimePlatform] ?? runtimePlatform} ${arch()}`
  : "浏览器";
const activeUpgradeDebugAction = ref<
  UpgradeFlowDebugMode | "reset-migration" | null
>(null);
let unsubscribeUpgradeStatus: (() => void) | null = null;
const {
  status: updateStatus,
  updateInfo,
  contentLength,
  downloadPercent,
  isCheckingUpdate,
  isUpdating,
  canInstallUpdate,
  checkForUpdates,
  installUpdate,
  updateChannel,
  initChannel,
  setChannel,
} = useAppUpdater();

const showUpdateProgress = computed(
  () =>
    updateStatus.value === "downloading" ||
    updateStatus.value === "installing" ||
    updateStatus.value === "relaunching"
);
const updateStatusText = computed(() => {
  switch (updateStatus.value) {
    case "downloading":
      return "正在下载更新";
    case "installing":
      return "正在安装更新";
    case "relaunching":
      return "更新已安装，正在重启";
    case "failed":
      return "更新失败，可尝试手动下载";
    default:
      return "";
  }
});
const updateButtonText = computed(() => {
  if (!canInstallUpdate.value) return "前往下载";
  if (updateStatus.value === "downloading") return "正在下载";
  if (updateStatus.value === "installing") return "正在安装";
  if (updateStatus.value === "relaunching") return "正在重启";
  return "立即更新";
});

// 检查更新
const checkUpdate = async (event?: MouseEvent) => {
  const forceShow = event?.altKey; // 按住 Alt 键强制显示
  try {
    const result = await checkForUpdates({ forceShow });
    if (result.available) {
      showUpdateDialog.value = true;
      if (forceShow) {
        customMessage.success("已强制显示更新弹窗 (Alt Key Detected)");
      }
    } else {
      customMessage.success(
        result.reason === "no-compatible-release"
          ? "当前渠道暂无适用于此安装方式的更新"
          : "当前已是最新版本"
      );
    }
  } catch (error) {
    errorHandler.error(error as Error, "检查更新失败", { showToUser: true });
  }
};

const handleManualDownload = () => {
  if (updateInfo.value?.url) {
    openUrl(updateInfo.value.url);
  }
  showUpdateDialog.value = false;
};

const handleUpdateConfirm = async () => {
  if (!canInstallUpdate.value) {
    handleManualDownload();
    return;
  }

  try {
    await installUpdate();
  } catch (error) {
    errorHandler.error(error as Error, "安装更新失败", { showToUser: true });
  }
};

async function refreshUpgradeStatus() {
  const status = await getUpgradeCenterStatus();
  releaseNotesHistoryAvailable.value = status.historyAvailable;
  hasPendingUpgrade.value = status.pending;
}

async function handleOpenReleaseNotes() {
  try {
    isOpeningUpgradeFlow.value = true;
    await openReleaseNotesArchive();
  } catch (error) {
    errorHandler.error(error as Error, "打开版本说明失败", {
      showToUser: true,
    });
  } finally {
    isOpeningUpgradeFlow.value = false;
  }
}

async function handleResumeUpgrade() {
  try {
    isOpeningUpgradeFlow.value = true;
    await resumePendingUpgrade();
  } catch (error) {
    errorHandler.error(error as Error, "继续升级事项失败", {
      showToUser: true,
    });
  } finally {
    isOpeningUpgradeFlow.value = false;
  }
}

async function handleUpgradeDebugAction(
  mode: UpgradeFlowDebugMode | "reset-migration"
) {
  try {
    activeUpgradeDebugAction.value = mode;
    if (mode === "reset-migration") {
      await openRecallMigrationFlowForDebug();
    } else {
      await openUpgradeFlowForDebug(mode);
    }
  } catch (error) {
    errorHandler.error(error as Error, "打开引导调试流程失败", {
      showToUser: true,
    });
  } finally {
    activeUpgradeDebugAction.value = null;
  }
}
// 链接
const links = [
  {
    title: "开发者",
    value: "miaotouy",
    icon: markRaw(User),
  },
  {
    title: "官网",
    value: "aiohub-app.com",
    icon: markRaw(HomeFilled),
    url: "https://aiohub-app.com",
  },
  {
    title: "文档",
    value: "docs.aiohub-app.com",
    icon: markRaw(Reading),
    url: "https://docs.aiohub-app.com",
  },
  {
    title: "仓库",
    value: "miaotouy/aio-hub",
    icon: markRaw(Link),
    url: "https://github.com/miaotouy/aio-hub",
  },
  {
    title: "许可证",
    value: "Apache License 2.0",
    icon: markRaw(DocumentCopy),
  },
];

// 支持项目
const supportActions = [
  {
    title: "给项目点个 Star",
    description: "在 GitHub 上为项目点亮 Star，这是对作者最大的鼓励",
    icon: markRaw(Star),
    action: "https://github.com/miaotouy/aio-hub",
  },
  {
    title: "爱发电赞助",
    description: "支持作者继续开发维护，探索更多创新功能",
    icon: markRaw(Present),
    action: "https://afdian.com/a/miaotouy",
    highlighted: true,
  },
];

// 赞助者
const sponsors = ["水云"];

// 打开外部链接
const openUrl = (url: string) => {
  openBrowserWindow(url, "_blank");
};

// 通道切换
const handleChannelChange = (channel: string) => {
  setChannel(channel as "stable" | "prerelease");
  customMessage.success(
    channel === "prerelease"
      ? "已切换至预发布版更新通道"
      : "已切换至稳定版更新通道"
  );
};

// 初始化
onMounted(async () => {
  if (isNativeRuntime()) {
    try {
      appInfo.value.name = await getName();
      appInfo.value.version = await getVersion();
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "获取应用信息失败",
        showToUser: false,
      });
    }
  }
  initChannel(appInfo.value.version);

  try {
    await refreshUpgradeStatus();
    unsubscribeUpgradeStatus = subscribeUpgradeCenterStatus((status) => {
      releaseNotesHistoryAvailable.value = status.historyAvailable;
      hasPendingUpgrade.value = status.pending;
    });
  } catch (error) {
    errorHandler.handle(error as Error, {
      userMessage: "读取版本升级状态失败",
      showToUser: false,
    });
  }
});
onBeforeUnmount(() => {
  unsubscribeUpgradeStatus?.();
});
</script>

<template>
  <div class="about-settings">
    <!-- 应用头部信息 -->
    <div class="app-header">
      <img :src="iconColor" alt="App Icon" class="app-icon" />
      <div class="app-info">
        <h1 class="app-name">{{ appInfo.name }}</h1>
        <div class="app-version-row">
          <p class="app-version">版本 {{ appInfo.version }}</p>
          <div class="version-actions">
            <el-button
              v-if="releaseNotesHistoryAvailable"
              link
              type="primary"
              size="small"
              :loading="isOpeningUpgradeFlow"
              @click="handleOpenReleaseNotes"
            >
              版本说明
            </el-button>
            <el-button
              v-if="hasPendingUpgrade"
              link
              type="warning"
              size="small"
              :disabled="isOpeningUpgradeFlow"
              @click="handleResumeUpgrade"
            >
              继续升级事项
            </el-button>
            <el-button
              link
              type="primary"
              size="small"
              :loading="isCheckingUpdate"
              @click="checkUpdate"
              title="按住 Alt 点击可强制测试弹窗"
            >
              检查更新
            </el-button>
          </div>
        </div>
        <dl class="app-build-info">
          <div>
            <dt>{{ isDevelopment ? "开发服务启动" : "前端构建开始" }}</dt>
            <dd>
              <time :datetime="buildTime">{{ formattedBuildTime }}</time>
            </dd>
          </div>
          <div>
            <dt>运行环境</dt>
            <dd>{{ runtimeDetails }}</dd>
          </div>
        </dl>
        <p class="app-description">
          提供多种实用的开发和日常工具，以及高可控性的LLM交互。
        </p>
      </div>
    </div>

    <!-- 更新通道配置 -->
    <div class="section">
      <div class="channel-config">
        <div class="channel-config__header">
          <span class="channel-config__label">更新通道</span>
          <el-tooltip
            :content="`当前版本 ${appInfo.version} 默认通道为 ${updateChannel === 'prerelease' ? '预发布版' : '稳定版'}`"
            placement="top"
          >
            <el-icon class="channel-config__hint" :size="14">
              <Present />
            </el-icon>
          </el-tooltip>
        </div>
        <el-radio-group
          :model-value="updateChannel"
          class="channel-config__radios"
          @change="handleChannelChange"
        >
          <el-radio-button value="stable">
            <div class="channel-option">
              <span class="channel-option__name">稳定版</span>
            </div>
          </el-radio-button>
          <el-radio-button value="prerelease">
            <div class="channel-option">
              <span class="channel-option__name">预发布版</span>
            </div>
          </el-radio-button>
        </el-radio-group>
        <p class="channel-config__tip">
          <template v-if="updateChannel === 'prerelease'">
            将检查最新的 Alpha / Beta / RC 预览版本，部分版本可能需要前往 GitHub
            手动下载
          </template>
          <template v-else> 仅检查正式版本，支持应用内自动安装 </template>
        </p>
      </div>
    </div>

    <div v-if="isDevelopment" class="section">
      <div class="upgrade-debug-panel">
        <div class="upgrade-debug-copy">
          <strong>更新引导手测</strong>
          <span>仅开发环境显示，可反复重开或忽略旧知识库迁移完成记录。</span>
        </div>
        <div class="upgrade-debug-actions">
          <el-button
            :loading="activeUpgradeDebugAction === 'restart'"
            :disabled="activeUpgradeDebugAction !== null"
            @click="handleUpgradeDebugAction('restart')"
          >
            重开当前引导
          </el-button>
          <el-button
            :loading="activeUpgradeDebugAction === 'redetect'"
            :disabled="activeUpgradeDebugAction !== null"
            @click="handleUpgradeDebugAction('redetect')"
          >
            重新检测并重开
          </el-button>
          <el-button
            type="primary"
            :loading="activeUpgradeDebugAction === 'reset-migration'"
            :disabled="activeUpgradeDebugAction !== null"
            @click="handleUpgradeDebugAction('reset-migration')"
          >
            忽略迁移记录并重开
          </el-button>
        </div>
      </div>
    </div>

    <!-- 项目信息 -->
    <div class="section">
      <div class="project-info">
        <div v-for="link in links" :key="link.title" class="info-item">
          <el-icon class="info-icon" :size="18">
            <component :is="link.icon" />
          </el-icon>
          <span class="info-label">{{ link.title }}：</span>
          <a
            v-if="link.url"
            class="info-value info-link"
            :href="link.url"
            @click.prevent="openUrl(link.url)"
          >
            {{ link.value }}
          </a>
          <span v-else class="info-value">{{ link.value }}</span>
        </div>
      </div>
    </div>

    <!-- 支持项目 -->
    <div class="section">
      <div class="support-container">
        <p class="support-description">
          AIO Hub 是完全免费的开源项目，你的支持将帮助：
        </p>
        <ul class="support-benefits">
          <li>🚀 持续添加新功能和工具</li>
          <li>🐛 及时修复问题和优化性能</li>
          <li>📚 完善文档和使用教程</li>
          <li>💡 探索更多创新想法</li>
        </ul>
        <div class="support-actions">
          <div
            v-for="action in supportActions"
            :key="action.title"
            class="support-action-card"
            :class="{ highlighted: action.highlighted }"
            @click="openUrl(action.action)"
          >
            <el-icon class="action-icon" :size="28">
              <component :is="action.icon" />
            </el-icon>
            <div class="action-content">
              <h3 class="action-title">{{ action.title }}</h3>
              <p class="action-description">{{ action.description }}</p>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 赞助者 -->
    <div class="section">
      <h2 class="section-title">赞助者</h2>
      <div class="sponsor-list">
        <span v-for="sponsor in sponsors" :key="sponsor" class="sponsor-name">
          {{ sponsor }}
        </span>
      </div>
    </div>

    <!-- 版权信息 -->
    <div class="copyright">
      <p>© 2025 miaotouy. All rights reserved.</p>
    </div>

    <!-- 更新弹窗 -->
    <BaseDialog
      v-model="showUpdateDialog"
      :title="`发现新版本 ${updateInfo?.version || ''}`"
      width="70vw"
      height="80vh"
    >
      <template #content>
        <div class="update-content">
          <div v-if="showUpdateProgress" class="update-progress">
            <el-progress
              :percentage="downloadPercent"
              :indeterminate="!contentLength"
            />
            <p v-if="updateStatusText" class="update-status">
              {{ updateStatusText }}
            </p>
          </div>
          <RichTextRenderer
            :content="updateInfo?.body || '此版本没有更新说明。'"
            :version="rendererVersion.V2_CUSTOM_PARSER"
          />
        </div>
      </template>
      <template #footer>
        <el-button :disabled="isUpdating" @click="showUpdateDialog = false">
          稍后
        </el-button>
        <el-button
          v-if="canInstallUpdate"
          :disabled="isUpdating"
          @click="handleManualDownload"
        >
          手动下载
        </el-button>
        <el-button
          type="primary"
          :loading="isUpdating"
          @click="handleUpdateConfirm"
        >
          {{ updateButtonText }}
        </el-button>
      </template>
    </BaseDialog>
  </div>
</template>

<style scoped>
.about-settings {
  padding: 0;
  width: 100%;
  box-sizing: border-box;
}

/* 应用头部 */
.app-header {
  display: flex;
  align-items: center;
  gap: 24px;
  padding: 32px;
  background: var(--el-bg-color-overlay);
  border-radius: 12px;
  margin-bottom: 24px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
  backdrop-filter: blur(var(--ui-blur));
}

.app-icon {
  width: 100px;
  height: 100px;
  flex-shrink: 0;
}

.app-info {
  flex: 1;
}

.app-name {
  margin: 0 0 8px 0;
  font-size: 32px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.app-version-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
}

.version-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.app-version {
  margin: 0;
  font-size: 16px;
  color: var(--el-color-primary);
  font-weight: 500;
}

.app-build-info {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin: 0 0 8px;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.app-build-info > div {
  display: flex;
  flex-wrap: wrap;
  gap: 0 6px;
}

.app-build-info dt {
  color: var(--el-text-color-secondary);
}

.app-build-info dd {
  margin: 0;
}

.app-description {
  margin: 0;
  font-size: 14px;
  color: var(--el-text-color-regular);
}

/* 区块 */
.section {
  margin-bottom: 24px;
  backdrop-filter: blur(var(--ui-blur));
}

.section-title {
  margin: 0 0 16px 0;
  font-size: 20px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.upgrade-debug-panel {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--card-bg);
}

.upgrade-debug-copy {
  display: grid;
  min-width: 0;
  gap: 4px;
}

.upgrade-debug-copy strong {
  color: var(--text-color);
  font-size: 14px;
}

.upgrade-debug-copy span {
  color: var(--text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.upgrade-debug-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.upgrade-debug-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

/* 项目信息 */
.project-info {
  padding: 16px;
  background: var(--el-bg-color-overlay);
  border-radius: 8px;
  border: 1px solid var(--el-border-color);
}

.info-item {
  margin: 0 0 16px 0;
  font-size: 14px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.info-item:last-child {
  margin-bottom: 0;
}

.info-icon {
  color: var(--el-color-primary);
  flex-shrink: 0;
}

.info-label {
  color: var(--el-text-color-regular);
  flex-shrink: 0;
}

.info-value {
  color: var(--el-text-color-primary);
  font-weight: 500;
}

.info-link {
  color: var(--el-color-primary);
  text-decoration: none;
  cursor: pointer;
  transition: opacity 0.2s ease;
}

.info-link:hover {
  text-decoration: underline;
  opacity: 0.85;
}

/* 支持项目 */
.support-container {
  padding: 20px;
  background: var(--el-bg-color-overlay);
  border-radius: 8px;
  border: 1px solid var(--el-border-color);
}

.support-description {
  margin: 0 0 12px 0;
  font-size: 14px;
  color: var(--el-text-color-regular);
  line-height: 1.6;
}

.support-benefits {
  margin: 0 0 20px 0;
  padding-left: 20px;
  color: var(--el-text-color-regular);
  font-size: 14px;
  line-height: 1.8;
}

.support-benefits li {
  margin-bottom: 4px;
}

.support-actions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 16px;
}

.support-action-card {
  display: flex;
  gap: 16px;
  padding: 20px;
  background: var(--el-fill-color-lighter);
  border-radius: 8px;
  border: 2px solid var(--el-border-color);
  cursor: pointer;
  transition: all 0.3s;
}

.support-action-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  border-color: var(--el-color-primary);
}

.support-action-card.highlighted {
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--el-color-primary) 10%, transparent),
    color-mix(in srgb, #ff69b4 8%, transparent)
  );
  border-color: var(--el-color-primary);
}

.support-action-card.highlighted:hover {
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--el-color-primary) 15%, transparent),
    color-mix(in srgb, #ff69b4 12%, transparent)
  );
  box-shadow: 0 6px 16px rgba(255, 105, 180, 0.2);
}

.action-icon {
  flex-shrink: 0;
  color: var(--el-color-primary);
}

.support-action-card.highlighted .action-icon {
  color: #ff69b4;
}

/* 赞助者 */
.sponsor-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 16px;
  background: var(--el-bg-color-overlay);
  border: 1px solid var(--el-border-color);
  border-radius: 8px;
}

.sponsor-name {
  padding: 6px 12px;
  color: var(--el-text-color-primary);
  font-size: 14px;
  font-weight: 500;
  background: var(--el-fill-color-lighter);
  border-radius: 999px;
}

.action-content {
  flex: 1;
  min-width: 0;
}

.action-title {
  margin: 0 0 6px 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.action-description {
  margin: 0;
  font-size: 13px;
  color: var(--el-text-color-regular);
  line-height: 1.5;
}

/* 版权信息 */
.copyright {
  margin-top: 32px;
  padding-top: 16px;
  border-top: 1px solid var(--el-border-color);
  text-align: center;
}

.copyright p {
  margin: 0;
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.update-content {
  padding: 0 8px;
}

.update-progress {
  padding: 8px 0 16px;
}

.update-status {
  margin: 8px 0 0;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

/* 响应式 */
/* 中等屏幕 (768px - 1024px) */
@media (max-width: 1024px) {
  .about-settings {
    padding: 20px;
  }
}

/* 平板屏幕 (576px - 768px) */
@media (max-width: 768px) {
  .about-settings {
    padding: 16px;
  }

  .app-header {
    flex-direction: column;
    text-align: center;
    padding: 24px;
    gap: 16px;
  }

  .app-icon {
    width: 80px;
    height: 80px;
  }

  .app-name {
    font-size: 24px;
  }

  .app-version-row,
  .app-build-info,
  .app-build-info > div {
    justify-content: center;
  }

  .section-title {
    font-size: 18px;
  }

  .upgrade-debug-panel {
    align-items: stretch;
    flex-direction: column;
  }

  .upgrade-debug-actions {
    justify-content: flex-start;
  }
}

/* 小屏手机 (<576px) */
@media (max-width: 576px) {
  .about-settings {
    padding: 12px;
  }

  .app-header {
    padding: 16px;
    gap: 12px;
  }

  .app-icon {
    width: 64px;
    height: 64px;
  }

  .app-name {
    font-size: 20px;
  }

  .app-version {
    font-size: 14px;
  }

  .app-description {
    font-size: 13px;
  }

  .section-title {
    font-size: 16px;
    margin-bottom: 12px;
  }

  .project-info {
    padding: 12px;
  }

  .info-item {
    font-size: 13px;
    margin-bottom: 12px;
  }
}
</style>
