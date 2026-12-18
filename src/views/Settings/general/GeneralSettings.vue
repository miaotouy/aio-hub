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
import { computed, ref } from "vue";
import RepositoryRecoveryDialog from "./RepositoryRecoveryDialog.vue";
import RepositoryStorageDialog from "./RepositoryStorageDialog.vue";
import { InfoFilled } from "@element-plus/icons-vue";
import { ElMessageBox } from "element-plus";
import { customMessage } from "@/utils/customMessage";
import { invoke } from "@/platform/native/core";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { formatDateTime } from "@/utils/time";
import { open as openDialog, save } from "@/platform/native/dialog";
import { writeFile } from "@/platform/native/fs";
import { getAppConfigDir } from "@/utils/appPath";
import type {
  ProxySettings,
  ProxyMode,
  DownloadSettings,
} from "@/utils/appSettings";

const recoveryVisible = ref(false);
const storageVisible = ref(false);
const configOperation = ref<"export" | "import" | null>(null);
const logger = createModuleLogger("GeneralSettings");
const errorHandler = createModuleErrorHandler("GeneralSettings");

const props = defineProps<{
  showTrayIcon: boolean;
  minimizeToTray: boolean;
  theme: string;
  autoAdjustWindowPosition: boolean;
  disableTauriDragDropHandler: boolean;
  sidebarMode: string;
  proxy: ProxySettings;
  timezone: string;
  download?: DownloadSettings;
}>();

const emit = defineEmits([
  "update:showTrayIcon",
  "update:minimizeToTray",
  "update:theme",
  "update:autoAdjustWindowPosition",
  "update:disableTauriDragDropHandler",
  "update:sidebarMode",
  "update:proxy",
  "commit-proxy",
  "update:timezone",
  "update:download",
  "configImported",
]);

const showTrayIcon = computed({
  get: () => props.showTrayIcon,
  set: (value) => emit("update:showTrayIcon", value),
});

const minimizeToTray = computed({
  get: () => props.minimizeToTray,
  set: (value) => emit("update:minimizeToTray", value),
});

const theme = computed({
  get: () => props.theme,
  set: (value) => emit("update:theme", value),
});

const autoAdjustWindowPosition = computed({
  get: () => props.autoAdjustWindowPosition,
  set: (value) => emit("update:autoAdjustWindowPosition", value),
});

const disableTauriDragDropHandler = computed({
  get: () => props.disableTauriDragDropHandler,
  set: (value) => emit("update:disableTauriDragDropHandler", value),
});

const sidebarMode = computed({
  get: () => props.sidebarMode,
  set: (value) => emit("update:sidebarMode", value),
});

const proxyMode = computed({
  get: () => props.proxy.mode,
  set: (value: ProxyMode) =>
    emit("update:proxy", { ...props.proxy, mode: value }),
});

const proxyUrl = computed({
  get: () => props.proxy.customUrl,
  set: (value: string) =>
    emit("update:proxy", { ...props.proxy, customUrl: value }),
});

const timezone = computed({
  get: () => props.timezone,
  set: (value) => emit("update:timezone", value),
});

const downloadSettings = computed(() => props.download);

const alwaysAskSavePath = computed({
  get: () => downloadSettings.value?.alwaysAskSavePath ?? false,
  set: (value) =>
    emit("update:download", {
      ...downloadSettings.value,
      alwaysAskSavePath: value,
    }),
});

const showNotification = computed({
  get: () => downloadSettings.value?.showNotification ?? true,
  set: (value) =>
    emit("update:download", {
      ...downloadSettings.value,
      showNotification: value,
    }),
});

const showDownloadButtonInTitleBar = computed({
  get: () => downloadSettings.value?.showDownloadButtonInTitleBar ?? true,
  set: (value) =>
    emit("update:download", {
      ...downloadSettings.value,
      showDownloadButtonInTitleBar: value,
    }),
});

const defaultDownloadPath = computed({
  get: () => downloadSettings.value?.defaultDownloadPath || "",
  set: (value) =>
    emit("update:download", {
      ...downloadSettings.value,
      defaultDownloadPath: value || undefined,
    }),
});

/**
 * 选择下载目录
 */
const handleSelectDownloadPath = async () => {
  try {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      defaultPath: defaultDownloadPath.value,
    });

    if (selected) {
      defaultDownloadPath.value = selected as string;
    }
  } catch (error) {
    errorHandler.error(error as Error, "选择下载目录失败");
  }
};

// 获取系统支持的所有时区
// @ts-ignore - TypeScript lib definitions might be outdated for this relatively new API
const timezones = Intl.supportedValuesOf
  ? Intl.supportedValuesOf("timeZone")
  : [];

// 清除窗口状态
const handleClearWindowState = async () => {
  try {
    await ElMessageBox.confirm(
      "确定要清除所有窗口的位置和大小记忆吗？下次打开窗口时将恢复默认位置。",
      "清除窗口状态",
      {
        confirmButtonText: "确定",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );

    await invoke("clear_all_window_configs");
    customMessage.success("窗口状态已清除");
  } catch (error) {
    if (error !== "cancel") {
      errorHandler.error(error as Error, "清除窗口状态失败");
    }
  }
};

// 打开配置文件目录
const handleOpenConfigDir = async () => {
  try {
    const appDir = await getAppConfigDir();

    // 使用后端命令打开目录
    try {
      await invoke("open_file_directory", { filePath: appDir });
    } catch (openError) {
      // 备用方案：复制路径到剪贴板
      logger.warn("无法直接打开目录，尝试复制路径", openError);

      const { writeText } = await import("@/platform/native/clipboard");
      await writeText(appDir);

      ElMessageBox.alert(
        `无法自动打开目录，路径已复制到剪贴板：\n${appDir}`,
        "提示",
        {
          confirmButtonText: "确定",
          type: "info",
          lockScroll: false,
        }
      );
    }
  } catch (error) {
    errorHandler.error(error as Error, "获取配置目录路径失败");
  }
};

// 导出配置
const handleExportConfig = async () => {
  if (configOperation.value) return;
  configOperation.value = "export";
  try {
    const filePath = await save({
      title: "导出配置",
      defaultPath: `AIO-Hub-Backup-${formatDateTime(new Date(), "yyyy-MM-dd")}.zip`,
      filters: [
        {
          name: "ZIP 压缩包",
          extensions: ["zip"],
        },
      ],
    });

    if (filePath) {
      // 调用后端命令导出所有模块的配置到 ZIP（返回二进制数据）
      const zipData = await invoke<number[]>("export_all_configs_to_zip");

      // 将二进制数据转换为 Uint8Array
      const zipBuffer = new Uint8Array(zipData);

      // 直接写入到用户选择的位置
      await writeFile(filePath, zipBuffer);

      customMessage.success("配置导出成功");
      logger.info("配置已导出", { filePath });

      // 导出成功后打开文件所在目录（使用后端命令绕过路径限制）
      try {
        await invoke("open_file_directory", { filePath });
      } catch (openError) {
        // 打开目录失败时静默处理，不影响主流程
        logger.warn("无法打开导出目录", openError);
      }
    }
  } catch (error) {
    errorHandler.error(error as Error, "导出配置失败");
  } finally {
    configOperation.value = null;
  }
};

// 导入配置
const handleImportConfig = async () => {
  if (configOperation.value) return;
  configOperation.value = "import";
  try {
    const filePath = await openDialog({
      title: "导入配置",
      multiple: false,
      filters: [
        {
          name: "ZIP 压缩包",
          extensions: ["zip"],
        },
      ],
    });

    if (!filePath) {
      return;
    }

    // 让用户选择导入模式
    let mergeMode = false;
    try {
      await ElMessageBox({
        title: "选择导入模式",
        message:
          "请选择如何导入配置：\n\n• 合并导入：合并配置和数据库记录，同名普通文件使用备份内容\n• 覆盖导入：替换备份中对应的配置文件和数据库，其他文件保留\n\n备份可能包含渠道密钥、聊天记录和插件数据，请确认来源可信。",
        showCancelButton: true,
        confirmButtonText: "合并导入",
        cancelButtonText: "覆盖导入",
        distinguishCancelAndClose: true,
        closeOnClickModal: false,
        type: "info",
        lockScroll: false,
      });
      // 用户选择了"合并导入"
      mergeMode = true;
    } catch (action) {
      if (action === "cancel") {
        // 用户选择了"覆盖导入"
        mergeMode = false;
      } else {
        // 用户关闭了对话框，取消操作
        return;
      }
    }

    // 调用后端命令从 ZIP 导入所有模块的配置
    const result = await invoke<string>("import_all_configs_from_zip", {
      zipFilePath: filePath as string,
      merge: mergeMode,
    });

    // 发出事件通知父组件配置已导入，需要重新加载
    emit("configImported", result);
    logger.info("配置已导入，请求父组件刷新", { result, mergeMode });
  } catch (error) {
    if (error !== "cancel") {
      errorHandler.error(error as Error, "导入配置失败");
    }
  } finally {
    configOperation.value = null;
  }
};
</script>

<template>
  <div class="setting-item">
    <div class="setting-label">
      <span>配置管理</span>
      <el-tooltip
        content="备份应用目录内的配置、数据库和资产。导出时临时暂停空闲插件，完成后恢复。备份含渠道密钥等私密数据，请妥善保存。"
        placement="top"
        :show-after="300"
      >
        <el-icon class="info-icon">
          <InfoFilled />
        </el-icon>
      </el-tooltip>
    </div>
    <div class="config-actions">
      <el-button @click="handleOpenConfigDir" size="small">
        打开配置目录
      </el-button>
      <el-button
        @click="handleExportConfig"
        size="small"
        :loading="configOperation === 'export'"
        :disabled="configOperation !== null"
      >
        导出配置
      </el-button>
      <el-button
        @click="handleImportConfig"
        size="small"
        :loading="configOperation === 'import'"
        :disabled="configOperation !== null"
      >
        导入配置
      </el-button>
      <el-button @click="storageVisible = true" size="small"
        >数据库空间</el-button
      >
      <el-button @click="recoveryVisible = true" size="small"
        >恢复检查</el-button
      >
    </div>
  </div>

  <RepositoryRecoveryDialog v-model="recoveryVisible" />
  <RepositoryStorageDialog v-model="storageVisible" />
  <el-divider />

  <div class="general-settings">
    <div class="setting-item">
      <div class="setting-label">
        <span>显示托盘图标</span>
        <el-tooltip
          content="是否在系统托盘显示应用图标，可实时生效"
          placement="top"
          :show-after="300"
        >
          <el-icon class="info-icon">
            <InfoFilled />
          </el-icon>
        </el-tooltip>
      </div>
      <el-switch v-model="showTrayIcon" />
    </div>

    <div class="setting-item">
      <div class="setting-label">
        <span>关闭到托盘</span>
        <el-tooltip
          content="启用后，点击关闭按钮时会最小化到系统托盘而不是退出程序"
          placement="top"
          :show-after="300"
        >
          <el-icon class="info-icon">
            <InfoFilled />
          </el-icon>
        </el-tooltip>
        <span v-if="!showTrayIcon" class="setting-hint warning">
          需要先启用【显示托盘图标】
        </span>
      </div>
      <el-switch v-model="minimizeToTray" :disabled="!showTrayIcon" />
    </div>

    <div class="setting-item">
      <div class="setting-label">
        <span>主题设置</span>
        <el-tooltip
          content="选择应用的主题模式"
          placement="top"
          :show-after="300"
        >
          <el-icon class="info-icon">
            <InfoFilled />
          </el-icon>
        </el-tooltip>
      </div>
      <el-radio-group v-model="theme">
        <el-radio-button value="auto">跟随系统</el-radio-button>
        <el-radio-button value="light">浅色</el-radio-button>
        <el-radio-button value="dark">深色</el-radio-button>
      </el-radio-group>
    </div>

    <div class="setting-item">
      <div class="setting-label">
        <span>侧边栏模式</span>
        <el-tooltip
          content="选择侧边栏的显示方式"
          placement="top"
          :show-after="300"
        >
          <el-icon class="info-icon">
            <InfoFilled />
          </el-icon>
        </el-tooltip>
      </div>
      <el-radio-group v-model="sidebarMode">
        <el-radio-button value="sidebar">默认</el-radio-button>
        <el-radio-button value="drawer">抽屉</el-radio-button>
        <el-radio-button value="dropdown">下拉菜单</el-radio-button>
      </el-radio-group>
    </div>

    <div class="setting-item">
      <div class="setting-label">
        <span>窗口位置记忆</span>
        <el-tooltip
          content="清除所有窗口的位置和大小记忆，恢复默认状态"
          placement="top"
          :show-after="300"
        >
          <el-icon class="info-icon">
            <InfoFilled />
          </el-icon>
        </el-tooltip>
      </div>
      <el-button @click="handleClearWindowState" size="small">
        清除窗口状态
      </el-button>
    </div>

    <div class="setting-item">
      <div class="setting-label">
        <span>自动调整窗口位置</span>
        <el-tooltip
          content="当工具窗口移动到屏幕外时，自动将其拉回可见区域"
          placement="top"
          :show-after="300"
        >
          <el-icon class="info-icon">
            <InfoFilled />
          </el-icon>
        </el-tooltip>
      </div>
      <el-switch v-model="autoAdjustWindowPosition" />
    </div>

    <div class="setting-item">
      <div class="setting-label">
        <span>H5 原生拖放兼容模式</span>
        <el-tooltip
          content="关闭时使用路径优先拖放；启用后使用 H5 原生 File 对象拖放。切换后需要重启应用"
          placement="top"
          :show-after="300"
        >
          <el-icon class="info-icon">
            <InfoFilled />
          </el-icon>
        </el-tooltip>
        <span class="setting-hint warning">需要重启应用</span>
      </div>
      <el-switch v-model="disableTauriDragDropHandler" />
    </div>

    <div class="setting-item">
      <div class="setting-label">
        <span>系统时区</span>
        <el-tooltip
          content="设置应用使用的时区，默认为系统本地时区"
          placement="top"
          :show-after="300"
        >
          <el-icon class="info-icon">
            <InfoFilled />
          </el-icon>
        </el-tooltip>
      </div>
      <el-select
        v-model="timezone"
        filterable
        placeholder="选择时区"
        style="width: 240px"
      >
        <el-option label="跟随系统" value="auto" />
        <el-option v-for="tz in timezones" :key="tz" :label="tz" :value="tz" />
      </el-select>
    </div>

    <div class="setting-item">
      <div class="setting-label">
        <span>网络代理</span>
        <el-tooltip
          content="设置应用的网络代理模式"
          placement="top"
          :show-after="300"
        >
          <el-icon class="info-icon">
            <InfoFilled />
          </el-icon>
        </el-tooltip>
      </div>
      <div class="setting-content-col">
        <el-radio-group v-model="proxyMode" @change="emit('commit-proxy')">
          <el-radio-button value="system">跟随系统</el-radio-button>
          <el-radio-button value="none">不使用代理</el-radio-button>
          <el-radio-button value="custom">自定义</el-radio-button>
        </el-radio-group>
        <div v-if="proxyMode === 'custom'" class="proxy-input-wrapper">
          <el-input
            v-model="proxyUrl"
            @change="emit('commit-proxy')"
            placeholder="例如 http://127.0.0.1:7890"
            clearable
            style="width: 100%"
          />
        </div>
      </div>
    </div>

    <el-divider />

    <div class="download-settings-section">
      <div class="setting-item">
        <div class="setting-label">
          <span>默认下载路径</span>
          <el-tooltip
            content="设置文件自动下载时的存放目录，留空则使用系统默认下载目录"
            placement="top"
            :show-after="300"
          >
            <el-icon class="info-icon">
              <InfoFilled />
            </el-icon>
          </el-tooltip>
        </div>
        <div class="path-selector">
          <el-input
            v-model="defaultDownloadPath"
            placeholder="系统默认下载目录"
            readonly
            size="small"
          >
            <template #append>
              <el-button @click="handleSelectDownloadPath">浏览</el-button>
            </template>
          </el-input>
          <el-button
            v-if="defaultDownloadPath"
            type="danger"
            link
            size="small"
            @click="defaultDownloadPath = ''"
            style="margin-left: 8px"
          >
            重置
          </el-button>
        </div>
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>总是询问保存位置</span>
          <el-tooltip
            content="启用后，每次下载都会弹出另存为对话框"
            placement="top"
            :show-after="300"
          >
            <el-icon class="info-icon">
              <InfoFilled />
            </el-icon>
          </el-tooltip>
        </div>
        <el-switch v-model="alwaysAskSavePath" />
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>显示下载完成通知</span>
          <el-tooltip
            content="下载完成后是否弹出系统通知"
            placement="top"
            :show-after="300"
          >
            <el-icon class="info-icon">
              <InfoFilled />
            </el-icon>
          </el-tooltip>
        </div>
        <el-switch v-model="showNotification" />
      </div>

      <div class="setting-item">
        <div class="setting-label">
          <span>标题栏显示下载按钮</span>
          <el-tooltip
            content="是否在应用标题栏显示下载管理器按钮"
            placement="top"
            :show-after="300"
          >
            <el-icon class="info-icon">
              <InfoFilled />
            </el-icon>
          </el-tooltip>
        </div>
        <el-switch v-model="showDownloadButtonInTitleBar" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.general-settings {
  padding: 0;
}

.setting-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px;
  border-radius: 8px;
  backdrop-filter: blur(var(--ui-blur));
  margin-bottom: 12px;
}

.setting-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: var(--text-color);
}

.setting-hint {
  font-size: 12px;
  padding: 3px 8px;
  border-radius: 4px;
  margin-left: 4px;
  white-space: nowrap;
}

.setting-hint.warning {
  color: var(--warning-color, #e6a23c);
  background-color: rgba(230, 162, 60, 0.1);
  border: 1px solid rgba(230, 162, 60, 0.3);
}

.info-icon {
  color: var(--text-color-secondary);
  cursor: help;
}

.config-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.setting-content-col {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}

.proxy-input-wrapper {
  width: 240px;
}

.path-selector {
  display: flex;
  align-items: center;
  width: 400px;
}

.path-selector :deep(.el-input) {
  flex: 1;
}
</style>
