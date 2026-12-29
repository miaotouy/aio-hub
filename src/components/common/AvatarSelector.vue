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
import { getBrowserClipboard } from "@/platform/browser";

import { ref, computed } from "vue";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import BaseDialog from "@/components/common/BaseDialog.vue";
import IconPresetSelector from "@/components/common/IconPresetSelector.vue";
import Avatar from "@/components/common/Avatar.vue";
import { PRESET_ICONS } from "@/config/preset-icons";
import DropZone from "@/components/common/DropZone.vue";
import {
  ChevronDown,
  TextCursorInput,
  Star,
  Upload,
  RotateCcw,
  Clock,
  X,
  Copy,
} from "lucide-vue-next";
import { useImageViewer } from "@/composables/useImageViewer";
import { LOBE_ICONS_MAP, LOCAL_ICONS_MAP } from "@/config/preset-icons";
import { acquireBlobUrl } from "@/utils/avatarImageCache";
import { processSvgContent } from "@/composables/useThemeAwareIcon";
import { useElementSize, createReusableTemplate } from "@vueuse/core";
import {
  invoke,
  getExtname,
  showOpenDialog,
  readDirectory,
  removeFileOrDir,
  getAppConfigDir,
  joinPath,
} from "@/platform";

/**
 * 判断一个图标字符串是否像一个内置的文件名（无路径分隔符，有扩展名）
 */
function isLikelyFilename(icon: string): boolean {
  if (!icon) return false;
  if (icon.startsWith("data:") || icon.includes("://")) return false;
  return (
    icon.includes(".") &&
    !icon.includes("/") &&
    !icon.includes("\\") &&
    !icon.includes(":")
  );
}

interface Props {
  modelValue: string;
  /** 将头像与输入控件并排，适用于档案标题等紧凑布局。 */
  compact?: boolean;
  /** 大头像与下拉菜单；额外来源由 menu 插槽提供。 */
  menu?: boolean;
  /** 用于上传专属头像，必须提供才能使用上传功能 */
  entityId?: string;
  /** 历史头像列表（由父组件传入，数据驱动） */
  avatarHistory?: string[];
  /**
   * AppData 下的存储子目录路径，由调用方传入。
   * 例如 `agent-manager/agents/{id}` 或
   * `user-profile-manager/user-profiles/{id}`。
   * 用于上传、读取历史和删除头像文件。
   */
  storageSubdirectory?: string;
  /**
   * 自定义头像解析函数。接收原始 icon 字符串，返回最终可用于显示的路径。
   * 如果不传，组件会基于 storageSubdirectory 自动拼接 appdata:// 路径。
   */
  resolveAvatarSrc?: (icon: string) => string;
  /** Optional file handling for callers that save an editor draft as a whole. */
  fileDraft?: {
    stage(input: string | Blob, extension: string): Promise<string>;
    markRemoval(filename: string): Promise<void>;
    preview(filename: string): string | undefined;
  };
  /** 用于 Avatar 的回退文本，建议使用 name 而非 displayName */
  nameForFallback?: string;
}
const props = withDefaults(defineProps<Props>(), {
  entityId: "",
  avatarHistory: () => [],
  storageSubdirectory: "",
  resolveAvatarSrc: undefined,
  nameForFallback: "图标",
});

const errorHandler = createModuleErrorHandler("AvatarSelector");

interface Emits {
  /** v-model 标准接口，传递纯 string 值 */
  (e: "update:modelValue", value: string): void;
  /** 当上传新头像导致历史记录变化时触发 */
  (e: "update:avatarHistory", value: string[]): void;
}
const emit = defineEmits<Emits>();

/** 统一的图标变更 emit 辅助函数 */
const emitIconChange = (value: string) => {
  emit("update:modelValue", value);
};

// 图片查看器
const imageViewer = useImageViewer();

// 响应式布局
const containerRef = ref<HTMLElement | null>(null);
const controlsContainerRef = ref<HTMLElement | null>(null);

const { width: containerWidth } = useElementSize(containerRef);
const { width: controlsContainerWidth } = useElementSize(controlsContainerRef);

// 控制整体布局 (横向/纵向)
const shouldStackPreview = computed(
  () => !props.compact && containerWidth.value < 500
);
const avatarSize = computed(() => {
  if (props.menu) return 160;
  if (props.compact) return 40;
  return shouldStackPreview.value ? 100 : 128;
});

// 单独控制按钮组是否换行
const shouldWrapButtons = computed(
  () => controlsContainerWidth.value < (props.compact ? 205 : 560)
);

// 复用按钮组模板
const [DefineActionButtons, ReuseActionButtons] = createReusableTemplate();

// 预设图标对话框
const showPresetIconDialog = ref(false);

// 历史头像对话框
const showHistoryDialog = ref(false);
const pathVisible = ref(false);
const avatarExtensions = ["png", "jpg", "jpeg", "gif", "svg", "webp", "ico"];

// 图像上传中状态
const isUploadingImage = ref(false);

// 历史头像列表
const isLoadingHistory = ref(false);

const historyAvatars = computed(() => {
  // 过滤并排序历史头像
  return [...props.avatarHistory].sort((a, b) => {
    const getTimestamp = (name: string) => {
      const match =
        name.match(/avatar-(\d+)/) || name.match(/avatar_migrated_(\d+)/);
      return match ? parseInt(match[1]) : 0;
    };

    const timeA = getTimestamp(a);
    const timeB = getTimestamp(b);

    if (timeA && timeB) return timeB - timeA;
    return b.localeCompare(a);
  });
});
// 仅根目录中实际列出的头像文件由选择器管理。导入包内的图片可能还被素材等引用。
const listAvatarFiles = async (directory: string) => {
  const entries = await readDirectory(directory);
  return entries
    .filter(
      (entry) =>
        entry.isFile && /\.(png|jpe?g|gif|webp|svg|ico)$/i.test(entry.name)
    )
    .map((entry) => entry.name);
};

// 加载历史头像，自动同步目录下的文件
const loadHistoryAvatars = async () => {
  if (!props.entityId || !props.storageSubdirectory) return;
  isLoadingHistory.value = true;

  try {
    const foundAvatars = await listAvatarFiles(
      await joinPath(await getAppConfigDir(), props.storageSubdirectory)
    );
    const unique = new Map<string, string>();
    for (const value of [...foundAvatars, ...props.avatarHistory])
      unique.set(resolveAvatarSource(value), value);
    const mergedHistory = [...unique.values()];

    // 如果有变化，通知父组件更新
    if (JSON.stringify(mergedHistory) !== JSON.stringify(props.avatarHistory)) {
      emit("update:avatarHistory", mergedHistory);
    }
  } catch (error) {
    // 如果目录不存在或其他错误，静默处理
    console.warn("Failed to sync history avatars:", error);
  } finally {
    isLoadingHistory.value = false;
  }
};

// 选择历史头像
const selectHistoryAvatar = (filename: string) => {
  emitIconChange(filename);
  customMessage.success("已切换为历史头像");
};

// 删除中的文件名集合（防止重复点击）
const deletingAvatars = ref<Set<string>>(new Set());

// 删除历史头像
const deleteHistoryAvatar = async (filename: string, event: Event) => {
  event.stopPropagation(); // 阻止冒泡到选择事件

  if (deletingAvatars.value.has(filename)) return;
  deletingAvatars.value.add(filename);

  try {
    if (!props.storageSubdirectory) {
      errorHandler.error("缺少 storageSubdirectory", "删除失败");
      return;
    }

    const directory = props.storageSubdirectory;
    const source = resolveAvatarSource(filename);
    const draft = props.fileDraft;
    let deletedFile = false;
    if (draft) {
      await draft.markRemoval(filename);
      if (props.fileDraft !== draft) return;
    } else {
      const prefix = `appdata://${directory}/`;
      const name = source.startsWith(prefix) ? source.slice(prefix.length) : "";
      const absoluteDirectory = await joinPath(
        await getAppConfigDir(),
        directory
      );
      if (
        name &&
        isLikelyFilename(name) &&
        (await listAvatarFiles(absoluteDirectory)).includes(name)
      ) {
        await removeFileOrDir(await joinPath(absoluteDirectory, name));
        deletedFile = true;
      }
    }

    emit(
      "update:avatarHistory",
      props.avatarHistory.filter((h) => resolveAvatarSource(h) !== source)
    );
    if (resolvedAvatarSrc.value === source) emitIconChange("");
    customMessage.success(deletedFile ? "已删除历史头像" : "已移除头像记录");
  } catch (error) {
    errorHandler.error(error, "删除头像失败");
  } finally {
    deletingAvatars.value.delete(filename);
  }
};

// 打开历史头像对话框
const openHistoryDialog = () => {
  showHistoryDialog.value = true;
  if (!props.fileDraft) loadHistoryAvatars();
};

// 打开预设图标选择器
const openPresetIconSelector = () => {
  showPresetIconDialog.value = true;
};

// 选择预设图标
const selectPresetIcon = (icon: any) => {
  // 恢复使用完整路径,保留 /model-icons/ 前缀
  emitIconChange(icon.path);
  showPresetIconDialog.value = false;
  customMessage.success("已选择预设图标");
};

function selectUploadedAvatar(filename: string) {
  emitIconChange(filename);
  emit("update:avatarHistory", [
    filename,
    ...props.avatarHistory.filter((entry) => entry !== filename),
  ]);
}

// 上传自定义图像
const uploadCustomImage = async (path?: string) => {
  const draft = props.fileDraft;
  try {
    const selectedPath =
      path ??
      (await showOpenDialog({
        multiple: false,
        filters: [
          {
            name: "图像文件",
            extensions: avatarExtensions,
          },
        ],
      }));

    if (
      !selectedPath ||
      Array.isArray(selectedPath) ||
      props.fileDraft !== draft
    )
      return;

    if (!props.entityId || !props.storageSubdirectory) {
      errorHandler.error("缺少 entityId 或 storageSubdirectory", "上传失败");
      return;
    }

    isUploadingImage.value = true;

    const extension = await getExtname(selectedPath);
    if (draft) {
      const filename = await draft.stage(selectedPath, extension);
      if (props.fileDraft !== draft) return;
      selectUploadedAvatar(filename);
      customMessage.success("已添加头像");
      return;
    }
    // 使用时间戳作为文件名的一部分，解决缓存问题并保留历史
    const timestamp = Date.now();
    const newFilename = `avatar-${timestamp}${extension ? `.${extension}` : ""}`;

    await invoke("copy_file_to_app_data", {
      sourcePath: selectedPath,
      subdirectory: props.storageSubdirectory,
      newFilename,
    });

    selectUploadedAvatar(newFilename);
    customMessage.success("专属头像上传成功");
  } catch (error) {
    errorHandler.error(error, "上传图像失败");
  } finally {
    isUploadingImage.value = false;
  }
};

// 从剪贴板粘贴图片
const isPastingImage = ref(false);

const pasteImageFromClipboard = async () => {
  if (!props.entityId || !props.storageSubdirectory) {
    errorHandler.error("缺少 entityId 或 storageSubdirectory", "粘贴失败");
    return;
  }

  isPastingImage.value = true;
  const draft = props.fileDraft;

  try {
    const clipboardItems = await getBrowserClipboard().read();

    let imageBlob: Blob | null = null;
    let mimeType = "";

    for (const item of clipboardItems) {
      // 优先查找 PNG，其次 JPEG/WebP
      for (const type of item.types) {
        if (type.startsWith("image/")) {
          imageBlob = await item.getType(type);
          mimeType = type;
          break;
        }
      }
      if (imageBlob) break;
    }

    if (!imageBlob) {
      customMessage.warning("剪贴板中没有图片");
      return;
    }

    // 确定文件扩展名
    const extMap: Record<string, string> = {
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/webp": "webp",
      "image/gif": "gif",
      "image/svg+xml": "svg",
    };
    const ext = extMap[mimeType] || "png";
    if (props.fileDraft !== draft) return;
    if (draft) {
      const filename = await draft.stage(imageBlob, ext);
      if (props.fileDraft !== draft) return;
      selectUploadedAvatar(filename);
      customMessage.success("已从剪贴板粘贴头像");
      return;
    }

    // 转换为 Uint8Array
    const arrayBuffer = await imageBlob.arrayBuffer();
    const fileData = Array.from(new Uint8Array(arrayBuffer));

    // 生成文件名
    const timestamp = Date.now();
    const newFilename = `avatar-${timestamp}.${ext}`;

    // 保存到 AppData
    await invoke("save_uploaded_file", {
      fileData,
      filename: newFilename,
      subdirectory: props.storageSubdirectory,
    });

    selectUploadedAvatar(newFilename);
    customMessage.success("已从剪贴板粘贴头像");
  } catch (error: any) {
    // 用户拒绝权限或其他错误
    if (error?.name === "NotAllowedError") {
      customMessage.warning("请允许访问剪贴板权限");
    } else {
      errorHandler.error(error, "粘贴图片失败");
    }
  } finally {
    isPastingImage.value = false;
  }
};

// 清除图标
const clearIcon = () => {
  // 清空图标，让 Avatar 组件自动显示回退文本
  emitIconChange("");
  customMessage.info("已重置为默认图标");
};

// 统一解析主预览和历史头像，确保调用方的路径工具对所有缩略图生效
const resolveAvatarSource = (rawIcon: string) => {
  const icon = rawIcon?.trim();
  if (!icon) return "";

  const preview = props.fileDraft?.preview(icon);
  if (preview) return preview;

  // 优先使用调用方提供的自定义解析函数
  if (props.resolveAvatarSrc) {
    return props.resolveAvatarSrc(icon);
  }

  // 默认逻辑：如果看起来像文件名且有 storageSubdirectory，自动拼接 appdata:// 路径
  if (props.storageSubdirectory && isLikelyFilename(icon)) {
    return `appdata://${props.storageSubdirectory}/${icon}`;
  }

  return icon;
};

// 解析最终的头像显示路径
const resolvedAvatarSrc = computed(() => resolveAvatarSource(props.modelValue));

// 检查图标是否为可点击的图片路径
const sanitizedModelValue = computed(() => {
  return resolvedAvatarSrc.value.trim().replace(/^"|"$/g, "").trim();
});

const isImagePath = computed(() => {
  const s = sanitizedModelValue.value;
  return (
    s &&
    (s.startsWith("/") ||
      s.startsWith("appdata://") ||
      s.startsWith("http://") ||
      s.startsWith("https://") ||
      s.startsWith("data:") ||
      (props.fileDraft && s.startsWith("blob:")))
  );
});

// 点击图标放大查看
const handleIconClick = async () => {
  // 只有当图标是图片路径时才打开查看器（不是 emoji）
  if (isImagePath.value) {
    const currentSrc = sanitizedModelValue.value;

    // 1. 处理 appdata:// 协议
    if (currentSrc.startsWith("appdata://")) {
      const blobUrl = await acquireBlobUrl(currentSrc);
      if (blobUrl) {
        // 如果是 SVG，尝试处理主题适配后再显示
        if (currentSrc.toLowerCase().endsWith(".svg")) {
          try {
            const resp = await fetch(blobUrl);
            const text = await resp.text();
            if (text.includes("<svg")) {
              const processed = processSvgContent(text);
              const dataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(processed)}`;
              imageViewer.show(dataUrl);
              return;
            }
          } catch (e) {
            // 失败则降级使用原始 blobUrl
          }
        }
        imageViewer.show(blobUrl);
      }
      return;
    }

    // 2. 处理预设图标 (Lobe 或 Local)
    if (LOBE_ICONS_MAP[currentSrc] || LOCAL_ICONS_MAP[currentSrc]) {
      const rawSvg = LOBE_ICONS_MAP[currentSrc] || LOCAL_ICONS_MAP[currentSrc];
      // 如果内容已经是 data: 或者是 URL 则直接用，否则视为 SVG 源码转为 Data URL
      if (
        rawSvg.startsWith("data:") ||
        rawSvg.startsWith("http") ||
        rawSvg.startsWith("/")
      ) {
        imageViewer.show(rawSvg);
      } else {
        const processed = processSvgContent(rawSvg);
        const dataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(processed)}`;
        imageViewer.show(dataUrl);
      }
      return;
    }

    // 3. 其他情况 (HTTP, Data URL, 相对路径)
    imageViewer.show(currentSrc);
  }
};
</script>

<template>
  <div class="avatar-selector-root">
    <div
      class="avatar-selector-layout"
      ref="containerRef"
      :class="{
        'is-stacked': menu || shouldStackPreview,
        'avatar-menu': menu,
        'is-dense': compact,
      }"
    >
      <div class="avatar-preview-container">
        <el-tooltip
          :content="isImagePath ? '点击放大查看' : ''"
          :disabled="!isImagePath"
          placement="top"
          :show-after="300"
        >
          <Avatar
            :src="resolvedAvatarSrc"
            :alt="nameForFallback"
            :size="avatarSize"
            :shape="menu ? 'circle' : 'square'"
            :radius="8"
            :border="false"
            :class="{ 'clickable-avatar': isImagePath }"
            @click="handleIconClick"
          />
        </el-tooltip>
        <DropZone
          v-if="menu && entityId && storageSubdirectory"
          overlay
          hide-content
          file-only
          show-overlay-on-drag
          drag-overlay-text="更换头像"
          :accept="avatarExtensions"
          :disabled="isUploadingImage || isPastingImage"
          @drop="(paths: string[]) => paths[0] && uploadCustomImage(paths[0])"
        />
      </div>
      <div v-if="menu" class="avatar-actions">
        <el-dropdown
          trigger="click"
          :disabled="isUploadingImage || isPastingImage"
        >
          <el-button size="small" :loading="isUploadingImage || isPastingImage"
            >更换头像<ChevronDown :size="14"
          /></el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <slot name="menu" />
              <template v-if="entityId && storageSubdirectory">
                <el-dropdown-item :icon="Upload" @click="uploadCustomImage()"
                  >上传本地图片</el-dropdown-item
                >
                <el-dropdown-item :icon="Copy" @click="pasteImageFromClipboard"
                  >从剪贴板粘贴</el-dropdown-item
                >
              </template>
              <el-dropdown-item :icon="Star" @click="openPresetIconSelector"
                >选择预设图标</el-dropdown-item
              >
              <el-dropdown-item
                :icon="TextCursorInput"
                @click="pathVisible = !pathVisible"
                >Emoji / 图片路径</el-dropdown-item
              >
              <el-dropdown-item divided :icon="RotateCcw" @click="clearIcon"
                >重置为默认头像</el-dropdown-item
              >
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-button
          v-if="entityId && storageSubdirectory"
          size="small"
          text
          :icon="Clock"
          aria-label="历史头像"
          @click="openHistoryDialog"
          >历史</el-button
        >
        <el-input
          v-if="pathVisible"
          aria-label="头像图标或路径"
          :model-value="modelValue"
          placeholder="Emoji 或图片路径"
          @update:model-value="emitIconChange"
          @keydown.enter.prevent="pathVisible = false"
        />
      </div>
      <div
        v-else
        class="icon-controls-container"
        ref="controlsContainerRef"
        :class="{ 'wrap-actions': shouldWrapButtons }"
      >
        <!-- 定义按钮组模板 -->
        <DefineActionButtons>
          <el-button-group
            :class="{ 'compact-button-group': shouldWrapButtons }"
          >
            <el-tooltip
              content="选择预设图标"
              placement="top"
              :show-after="300"
            >
              <el-button
                aria-label="选择预设图标"
                @click="openPresetIconSelector"
              >
                <el-icon><Star /></el-icon>
              </el-button>
            </el-tooltip>

            <el-tooltip
              v-if="entityId && storageSubdirectory"
              :content="
                fileDraft ? '上传专属头像' : '上传专属头像 (存入 AppData)'
              "
              placement="top"
              :show-after="300"
            >
              <el-button
                aria-label="上传头像"
                @click="uploadCustomImage()"
                :loading="isUploadingImage"
              >
                <el-icon><Upload /></el-icon>
              </el-button>
            </el-tooltip>

            <!-- 从剪贴板粘贴图片 -->
            <el-tooltip
              v-if="entityId && storageSubdirectory"
              content="从剪贴板粘贴图片"
              placement="top"
              :show-after="300"
            >
              <el-button
                aria-label="从剪贴板粘贴图片"
                @click="pasteImageFromClipboard"
                :loading="isPastingImage"
              >
                <el-icon><Copy /></el-icon>
              </el-button>
            </el-tooltip>

            <!-- 历史头像选择按钮 -->
            <el-tooltip
              v-if="entityId && storageSubdirectory"
              content="历史头像"
              placement="top"
              :show-after="300"
            >
              <el-button aria-label="历史头像" @click="openHistoryDialog">
                <el-icon><Clock /></el-icon>
              </el-button>
            </el-tooltip>

            <el-tooltip content="重置为默认" placement="top" :show-after="300">
              <el-button aria-label="重置为默认头像" @click="clearIcon">
                <el-icon><RotateCcw /></el-icon>
              </el-button>
            </el-tooltip>
          </el-button-group>
        </DefineActionButtons>

        <el-input
          :model-value="modelValue"
          @update:model-value="(val: string) => emitIconChange(val)"
          :placeholder="
            compact ? 'Emoji 或路径' : '输入 Emoji / 路径 / 上传头像'
          "
          aria-label="头像图标或路径"
          class="icon-input"
        >
          <!-- 宽屏模式：显示在 Input 内部 -->
          <template #append v-if="!compact && !shouldWrapButtons">
            <ReuseActionButtons />
          </template>
        </el-input>

        <!-- 紧凑模式：显示在 Input 下方 -->
        <div
          v-if="compact || shouldWrapButtons"
          class="compact-actions-wrapper"
        >
          <ReuseActionButtons />
        </div>

        <div v-if="!compact" class="form-hint">
          支持 Emoji、预设图标、本地路径引用{{
            entityId && storageSubdirectory ? "、上传或粘贴图片" : ""
          }}。
        </div>
      </div>
    </div>

    <!-- 历史头像对话框 -->
    <BaseDialog
      v-model="showHistoryDialog"
      title="历史头像"
      width="520px"
      height="auto"
    >
      <template #content>
        <div class="history-dialog-content">
          <div v-if="isLoadingHistory" class="loading-state">
            <span>加载中...</span>
          </div>

          <div v-else-if="historyAvatars.length === 0" class="empty-state">
            <el-icon :size="48" color="var(--el-text-color-placeholder)"
              ><Clock
            /></el-icon>
            <p>暂无上传记录</p>
          </div>

          <div v-else class="history-avatar-grid">
            <div
              v-for="filename in historyAvatars"
              :key="filename"
              class="history-avatar-item"
              :class="{
                active: resolvedAvatarSrc === resolveAvatarSource(filename),
              }"
              @click="selectHistoryAvatar(filename)"
            >
              <Avatar
                :src="resolveAvatarSource(filename)"
                :size="64"
                shape="square"
                :radius="8"
              />
              <div
                class="delete-overlay"
                @click="deleteHistoryAvatar(filename, $event)"
              >
                <el-icon :size="14"><X /></el-icon>
              </div>
              <div
                v-if="resolvedAvatarSrc === resolveAvatarSource(filename)"
                class="active-badge"
              >
                当前
              </div>
            </div>
          </div>

          <div class="history-hint">
            点击选择头像，悬停显示删除按钮。{{
              fileDraft ? "移除后可撤销。" : "删除操作不可恢复。"
            }}
          </div>
        </div>
      </template>
    </BaseDialog>

    <!-- 预设图标选择对话框 -->
    <BaseDialog
      v-model="showPresetIconDialog"
      title="选择预设图标"
      width="80%"
      height="70vh"
    >
      <template #content>
        <IconPresetSelector
          :icons="PRESET_ICONS"
          :get-icon-path="(path: string) => path"
          show-search
          show-categories
          @select="selectPresetIcon"
        />
      </template>
    </BaseDialog>
  </div>
</template>

<style scoped>
.avatar-selector-root {
  width: 100%;
}

.avatar-selector-layout {
  display: flex;
  flex-direction: row;
  gap: 16px;
  width: 100%;
  align-items: flex-start;
}

.avatar-selector-layout.is-stacked {
  flex-direction: column;
  align-items: center;
}

.avatar-menu {
  gap: 12px;
}
.avatar-menu .avatar-preview-container :deep(.avatar-container) {
  max-width: var(--profile-avatar-size, 160px);
  max-height: var(--profile-avatar-size, 160px);
}
.avatar-menu .avatar-preview-container {
  position: relative;
  display: flex;
  border-radius: 50%;
  background: color-mix(in srgb, var(--primary-color) 9%, transparent);
  outline: 1px solid color-mix(in srgb, var(--text-color) 12%, transparent);
}
.avatar-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 6px;
}
.avatar-menu :deep(.avatar-fallback),
.avatar-menu :deep(.avatar-emoji) {
  font-size: calc(var(--profile-avatar-size, 160px) * 0.45) !important;
}
.avatar-actions .el-button {
  min-height: 28px;
}
.avatar-selector-layout.is-stacked .icon-controls-container {
  width: 100%;
}

.compact-actions-wrapper {
  margin-top: 8px;
  display: flex;
  justify-content: center;
  width: 100%;
}

.compact-button-group {
  display: flex;
  width: 100%;
}

.compact-button-group .el-button {
  flex: 1;
}

.avatar-preview-container {
  flex-shrink: 0;
}

.icon-controls-container {
  flex: 1;
  display: flex;
  flex-direction: column;
}

.avatar-selector-layout.is-dense {
  align-items: center;
  gap: 8px;
}

.is-dense .icon-controls-container {
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
}

.is-dense .icon-controls-container.wrap-actions {
  grid-template-columns: minmax(0, 1fr);
}

.is-dense .compact-actions-wrapper {
  margin-top: 0;
}

.is-dense .compact-actions-wrapper :deep(.el-button) {
  width: 26px;
  min-width: 0;
  padding: 0;
}

.icon-input {
  width: 100%;
}

.form-hint {
  font-size: 12px;
  color: var(--text-color-secondary);
  margin-top: 6px;
}

/* 可点击的头像 */
.clickable-avatar {
  cursor: pointer;
  transition: opacity 0.2s;
}

.clickable-avatar:hover {
  opacity: 0.8;
}

/* 历史头像对话框样式 */
.history-dialog-content {
  padding: 4px 0;
}

.loading-state,
.empty-state {
  padding: 40px 20px;
  text-align: center;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.history-avatar-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
  gap: 12px;
}

.history-avatar-item {
  position: relative;
  cursor: pointer;
  border: 2px solid transparent;
  border-radius: 10px;
  transition: all 0.2s;
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 4px;
  aspect-ratio: 1;
}

.history-avatar-item:hover {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity, 1) * 0.08)
  );
  border-color: var(--el-border-color-lighter);
}

.history-avatar-item.active {
  border-color: var(--el-color-primary);
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity, 1) * 0.1)
  );
}

/* 删除按钮覆盖层 */
.delete-overlay {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background-color: var(--el-color-danger);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transform: scale(0.7);
  transition: all 0.2s ease;
  cursor: pointer;
  z-index: 2;
}

.history-avatar-item:hover .delete-overlay {
  opacity: 1;
  transform: scale(1);
}

.delete-overlay:hover {
  background-color: var(--el-color-danger-dark-2);
  transform: scale(1.1);
}

/* 当前使用标记 */
.active-badge {
  position: absolute;
  bottom: 2px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 10px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: 4px;
  background-color: var(--el-color-primary);
  color: #fff;
  white-space: nowrap;
  z-index: 2;
}

.history-hint {
  margin-top: 12px;
  padding-top: 10px;
  border-top: var(--border-width) solid var(--border-color);
  font-size: 12px;
  color: var(--el-text-color-placeholder);
  text-align: center;
}
</style>
