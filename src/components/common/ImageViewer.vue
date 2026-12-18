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
  <Teleport v-if="overlayVisible && overlayRef" :to="overlayRef">
    <div class="viewer-actions" @click.stop>
      <slot name="actions" />
      <button
        v-if="stickerSheet"
        type="button"
        class="split-sheet"
        :disabled="splitting"
        @click.stop="splitCurrent"
      >
        切分拼图
      </button>
    </div>
  </Teleport>
  <div ref="containerRef" class="image-viewer-container">
    <img
      v-for="(image, index) in images"
      :key="index"
      :src="image"
      :alt="`Image ${index + 1}`"
      style="display: none"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch } from "vue";
import Viewer from "viewerjs";
import {
  openStickerSheet,
  loadGallerySheetImage,
  type SheetOptions,
} from "@/composables/useStickerSheet";
import { useOverlayZIndex } from "@/composables/useDialogZIndex";
import { useOverlayFocus } from "@/composables/useOverlayFocus";
import "viewerjs/dist/viewer.css";

export interface ImageViewerProps {
  /** 图片列表 */
  images?: string[];
  /** 初始显示的图片索引 */
  initialIndex?: number;
  /** viewer.js 配置选项 */
  options?: Viewer.Options;
  stickerSheet?: SheetOptions & { assetId?: string };
}

const props = withDefaults(defineProps<ImageViewerProps>(), {
  images: () => [],
  initialIndex: 0,
  options: () => ({}),
});

const emit = defineEmits<{
  /** 查看器关闭事件 */
  close: [];
  /** 图片切换事件 */
  change: [index: number];
}>();

const containerRef = ref<HTMLElement>();
let viewerInstance: Viewer | null = null;
// Viewer.js 的类型声明省略了实际生成的容器。
const overlayRef = ref<HTMLElement | null>(null);
const overlayVisible = ref(false);
const layerVisible = ref(false);
const { zIndex, bringToFront } = useOverlayZIndex(
  () => layerVisible.value,
  () => props.options?.zIndex ?? 0
);
useOverlayFocus(overlayRef, () => overlayVisible.value);

const splitting = ref(false);
async function splitCurrent() {
  const sheet = props.stickerSheet;
  const current =
    overlayRef.value?.querySelector<HTMLImageElement>(".viewer-canvas img");
  if (!sheet || !current?.complete || splitting.value) return;
  splitting.value = true;
  try {
    const loaded = sheet.assetId
      ? await loadGallerySheetImage(sheet.assetId)
      : { image: current, sheetPlan: sheet.sheetPlan };
    if (
      loaded &&
      current.isConnected &&
      props.stickerSheet?.assetId === sheet.assetId &&
      openStickerSheet(loaded.image, {
        managedProfile: sheet.managedProfile,
        origin: sheet.origin,
        sheetPlan: loaded.sheetPlan,
      })
    )
      hide();
  } finally {
    splitting.value = false;
  }
}
// Viewer.js 默认配置
const defaultOptions: Viewer.Options = {
  inline: false,
  button: true, // 显示右上角关闭按钮
  navbar: true, // 显示底部缩略图导航
  title: true, // 显示标题（图片名称和尺寸）
  toolbar: {
    zoomIn: 1,
    zoomOut: 1,
    oneToOne: 1,
    reset: 1,
    prev: 1,
    play: {
      show: 1,
      size: "large",
    },
    next: 1,
    rotateLeft: 1,
    rotateRight: 1,
    flipHorizontal: 1,
    flipVertical: 1,
  },
  tooltip: true, // 显示缩放百分比
  movable: true, // 可拖动
  zoomable: true, // 可缩放
  rotatable: true, // 可旋转
  scalable: true, // 可缩放
  transition: true, // 使用 CSS3 过渡
  fullscreen: true, // 支持全屏
  keyboard: true, // 支持键盘操作
  url: "src", // 大图 URL 属性

  // 事件回调
  viewed(event: CustomEvent) {
    const index = event.detail.index;
    emit("change", index);
  },
  hide() {
    emit("close");
  },
};

/**
 * 初始化 Viewer 实例
 */
const initViewer = () => {
  if (containerRef.value && !viewerInstance) {
    const mergedOptions: Viewer.Options = {
      ...defaultOptions,
      ...props.options,
      toolbar: {
        ...(defaultOptions.toolbar as Record<string, any>),
        ...((props.options?.toolbar as Record<string, any>) || {}),
      },
    };

    const onShow = mergedOptions.show;
    mergedOptions.show = function (event) {
      onShow?.call(this, event);
      if (event.defaultPrevented || mergedOptions.inline) return;
      overlayRef.value =
        (viewerInstance as (Viewer & { viewer: HTMLElement }) | null)?.viewer ??
        null;
      if (layerVisible.value) bringToFront();
      else layerVisible.value = true;
      if (overlayRef.value)
        overlayRef.value.style.zIndex = String(zIndex.value);
      if (mergedOptions.focus !== false && mergedOptions.keyboard !== false) {
        overlayVisible.value = true;
      }
    };
    const onHidden = mergedOptions.hidden;
    mergedOptions.hidden = function (event) {
      overlayVisible.value = false;
      layerVisible.value = false;
      onHidden?.call(this, event);
    };
    viewerInstance = new Viewer(containerRef.value, mergedOptions);
  }
};

/**
 * 销毁 Viewer 实例
 */
const destroyViewer = () => {
  if (viewerInstance) {
    viewerInstance.destroy();
    overlayVisible.value = false;
    layerVisible.value = false;
    viewerInstance = null;
  }
};

/**
 * 显示图片查看器
 * @param index 要显示的图片索引
 */
const show = (index = props.initialIndex) => {
  if (viewerInstance) {
    viewerInstance.view(index);
  }
};

/**
 * 隐藏图片查看器
 */
const hide = () => {
  if (viewerInstance) {
    viewerInstance.hide();
  }
};

/**
 * 显示上一张图片
 */
const prev = () => {
  if (viewerInstance) {
    viewerInstance.prev();
  }
};

/**
 * 显示下一张图片
 */
const next = () => {
  if (viewerInstance) {
    viewerInstance.next();
  }
};

/**
 * 放大图片
 * @param ratio 缩放比例，默认 0.1
 */
const zoomIn = (ratio = 0.1) => {
  if (viewerInstance) {
    viewerInstance.zoom(ratio);
  }
};

/**
 * 缩小图片
 * @param ratio 缩放比例，默认 -0.1
 */
const zoomOut = (ratio = -0.1) => {
  if (viewerInstance) {
    viewerInstance.zoom(ratio);
  }
};

/**
 * 重置图片
 */
const reset = () => {
  if (viewerInstance) {
    viewerInstance.reset();
  }
};

/**
 * 旋转图片
 * @param degree 旋转角度，默认 90
 */
const rotate = (degree = 90) => {
  if (viewerInstance) {
    viewerInstance.rotate(degree);
  }
};

/**
 * 进入全屏模式
 */
const fullscreen = () => {
  if (viewerInstance) {
    viewerInstance.full();
  }
};

/**
 * 更新图片列表
 */
const update = () => {
  if (viewerInstance) {
    viewerInstance.update();
  }
};

// 暴露方法给父组件
defineExpose({
  show,
  hide,
  prev,
  next,
  zoomIn,
  zoomOut,
  reset,
  rotate,
  fullscreen,
  update,
});

// 监听图片列表变化，重新初始化
watch(
  () => props.images,
  () => {
    destroyViewer();
    initViewer();
  },
  { deep: true }
);

onMounted(() => {
  initViewer();

  // 组件挂载后如果有初始索引，自动显示
  if (props.images.length > 0 && props.initialIndex >= 0) {
    show(props.initialIndex);
  }
});

onBeforeUnmount(() => {
  destroyViewer();
});
</script>

<style scoped>
.viewer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  position: absolute;
  left: 16px;
  top: 14px;
  z-index: 2;
}
.split-sheet {
  padding: 7px 12px;
  border-radius: 7px;
  background: var(--floating-card-bg);
  color: var(--text-color);
  border: 1px solid var(--border-color);
  cursor: pointer;
}
.split-sheet:hover {
  border-color: var(--el-color-primary);
}
</style>

<style lang="css">
/**
 * 标题栏避让
 * 标题栏现在是文档流布局（position: relative），而 viewer.js 生成的容器为 position: fixed 全屏覆盖，
 * 因此需要手动偏移顶部距离来避开标题栏区域。
 */
.viewer-backdrop {
  top: var(--titlebar-height, 36px) !important;
  height: calc(100vh - var(--titlebar-height, 36px)) !important;
}

.viewer-container {
  top: var(--titlebar-height, 36px) !important;
  height: calc(100vh - var(--titlebar-height, 36px)) !important;
}
</style>
