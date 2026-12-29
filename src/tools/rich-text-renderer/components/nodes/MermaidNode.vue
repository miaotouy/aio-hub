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
  <div
    class="mermaid-node"
    :class="{ 'seamless-mode': seamless, hovered: isHovered }"
    @mouseenter="handleMouseEnter"
    @mouseleave="handleMouseLeave"
  >
    <div class="mermaid-header" :class="{ floating: seamless }">
      <div class="language-info">
        <span class="language-tag">Mermaid</span>
      </div>
      <div class="header-actions">
        <!-- 修复状态指示器 -->
        <el-tooltip
          v-if="wasFixed"
          :content="
            showOriginal
              ? '当前显示原始代码'
              : error
                ? '代码已尝试自动修复（仍有错误）'
                : '代码已自动修复'
          "
          :show-after="300"
        >
          <button
            class="fix-indicator"
            :class="{ 'showing-original': showOriginal }"
            @click="toggleOriginal"
          >
            <Wrench :size="12" />
            <span class="fix-text">{{ showOriginal ? "原始" : "已修复" }}</span>
          </button>
        </el-tooltip>

        <!-- 缩放控制 -->
        <el-tooltip content="缩小" :show-after="300">
          <button
            class="action-btn"
            :disabled="currentScale <= scaleMin"
            @click="decreaseScale"
          >
            <Minus :size="14" />
          </button>
        </el-tooltip>
        <el-tooltip content="重置缩放" :show-after="300">
          <button
            class="action-btn"
            :disabled="currentScale === defaultScale"
            @click="resetScale"
          >
            <RotateCcw :size="14" />
          </button>
        </el-tooltip>
        <el-tooltip content="放大" :show-after="300">
          <button
            class="action-btn"
            :disabled="currentScale >= scaleMax"
            @click="increaseScale"
          >
            <Plus :size="14" />
          </button>
        </el-tooltip>

        <!-- 独立查看按钮 -->
        <el-tooltip content="在悬浮窗中查看" :show-after="300">
          <button class="action-btn" @click="openViewer">
            <ExternalLink :size="14" />
          </button>
        </el-tooltip>

        <!-- 下载按钮 -->
        <el-tooltip content="下载 SVG" :show-after="300">
          <button class="action-btn" @click="downloadSvg" :disabled="!!error">
            <Download :size="14" />
          </button>
        </el-tooltip>

        <!-- 复制按钮 -->
        <el-tooltip :content="copied ? '已复制' : '复制代码'" :show-after="300">
          <button
            class="action-btn"
            :class="{ 'action-btn-active': copied }"
            @click="copyCode"
          >
            <Check v-if="copied" :size="14" />
            <Copy v-else :size="14" />
          </button>
        </el-tooltip>

        <!-- 展开/折叠按钮 -->
        <el-tooltip :content="isExpanded ? '折叠' : '展开'" :show-after="300">
          <button class="action-btn" @click="toggleExpand">
            <Minimize2 v-if="isExpanded" :size="14" />
            <Maximize2 v-else :size="14" />
          </button>
        </el-tooltip>
      </div>
    </div>
    <div
      class="mermaid-container"
      :class="{ expanded: isExpanded }"
      ref="containerRef"
      :style="restorePlaceholderStyle"
    >
      <!-- 错误状态：只有在稳定状态下的错误才显示 -->
      <div v-if="error && nodeStatus === 'stable'" class="mermaid-error">
        <div class="error-title">图表渲染失败</div>
        <div class="error-message">{{ error }}</div>
        <details class="error-details">
          <summary>
            查看源代码{{
              showOriginal ? "" : wasFixed ? " (已尝试自动修复)" : ""
            }}
          </summary>
          <pre class="error-code">{{ activeContent }}</pre>
        </details>
      </div>

      <!-- 加载状态：只有在 pending 且从未渲染成功过时显示 -->
      <div
        v-else-if="nodeStatus === 'pending' && !hasRendered"
        class="mermaid-pending"
      >
        <div class="pending-icon">
          <Loader2 class="animate-spin" :size="24" />
        </div>
        <div class="pending-text">正在接收图表数据...</div>
      </div>

      <!-- 图表显示区域：只要渲染成功过就显示，即使现在是 pending 状态。但如果有错误且已稳定，则隐藏 -->
      <div
        v-show="hasRendered && !(error && nodeStatus === 'stable')"
        ref="mermaidRef"
        class="mermaid-svg"
      ></div>
    </div>
  </div>

  <!-- 交互式查看器对话框 -->
  <BaseDialog
    v-model="showViewer"
    title="Mermaid 图表查看器"
    width="95%"
    height="85vh"
  >
    <MermaidInteractiveViewer :content="activeContent" />
  </BaseDialog>
</template>

<script setup lang="ts">
import { getBrowserClipboard } from "@/platform/browser";

import {
  useRendererNodeState,
  useRendererDisplayHold,
  rendererViewportKey,
} from "../../composables/useRendererViewState";
import {
  ref,
  computed,
  onMounted,
  onBeforeUnmount,
  watch,
  nextTick,
  useAttrs,
  inject,
  type Ref,
} from "vue";

// 禁用属性继承以避免警告
defineOptions({
  inheritAttrs: false,
});
import {
  Copy,
  Check,
  Plus,
  Minus,
  RotateCcw,
  Download,
  Maximize2,
  Minimize2,
  ExternalLink,
  Loader2,
  Wrench,
} from "lucide-vue-next";
import { artifactScopeKey } from "@/tools/rich-text-renderer/composables/artifactScope";
import { useTheme } from "@composables/useTheme";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler, ErrorLevel } from "@/utils/errorHandler";
import { fixMermaidCode } from "@/utils/mermaidFixer";
import { useRendererLayoutTask } from "../../composables/useRendererLayoutState";
import { renderMermaid } from "../../utils/mermaidRuntime";
import BaseDialog from "@/components/common/BaseDialog.vue";
import MermaidInteractiveViewer from "../MermaidInteractiveViewer.vue";
import {
  RICH_TEXT_CONTEXT_KEY,
  type RichTextContext,
} from "../../../../shared/rich-text/types";

const errorHandler = createModuleErrorHandler("MermaidNode");

const props = withDefaults(
  defineProps<{
    nodeId: string;
    content: string;
    seamless?: boolean;
  }>(),
  {
    seamless: undefined,
  }
);

// 注入上下文以获取全局设置
const context = inject<RichTextContext>(RICH_TEXT_CONTEXT_KEY);
const seamlessMode = context?.seamlessMode;

// 无边框模式：优先使用 prop，其次使用上下文
const seamless = computed(() => {
  if (props.seamless !== undefined) {
    return props.seamless;
  }
  return seamlessMode?.value ?? false;
});

// 悬停状态管理
const isHovered = ref(false);
let hoverTimer: ReturnType<typeof setTimeout> | null = null;
let copiedTimer: ReturnType<typeof setTimeout> | null = null;
let isUnmounted = false;

const handleMouseEnter = () => {
  if (hoverTimer) clearTimeout(hoverTimer);
  isHovered.value = true;
};

const handleMouseLeave = () => {
  // 延迟隐藏，给用户一点移动鼠标的时间
  hoverTimer = setTimeout(() => {
    isHovered.value = false;
  }, 100);
};

// 修复后的代码（只有在渲染失败后才会被设置）
const viewState = useRendererNodeState(() => props.nodeId, "mermaid");
const fixedContent = viewState.ref<string | null>("fixedContent", null);

// 判断当前渲染是否使用了修复后的代码
const wasFixed = computed(
  () => fixedContent.value !== null && fixedContent.value !== props.content
);

// 是否强制显示原始内容（用户手动切换）
const showOriginal = viewState.ref("showOriginal", false);

/**
 * 削掉最后一行（用于流式渲染时避免不完整的行导致渲染失败）
 * 只有当内容有多行时才削掉最后一行
 */
const trimLastLine = (content: string): string => {
  const lines = content.split("\n");
  // 至少保留 2 行（图表类型声明 + 至少一行内容）才进行裁剪
  if (lines.length <= 2) {
    return content;
  }
  // 删除最后一行
  return lines.slice(0, -1).join("\n");
};

/**
 * 用于渲染的内容
 * 在流式状态下，削掉最后一行以避免不完整的语法
 * 在稳定状态下，使用完整内容
 */
const renderableContent = computed(() => {
  // 如果用户选择显示原始内容，则始终用原始内容
  if (showOriginal.value) {
    return nodeStatus.value === "pending"
      ? trimLastLine(props.content)
      : props.content;
  }

  // 如果有修复后的内容，直接使用它（不再进行裁剪，因为修复是基于已裁剪的内容进行的）
  if (fixedContent.value !== null) {
    return fixedContent.value;
  }

  // 在流式状态下，削掉最后一行
  if (nodeStatus.value === "pending") {
    return trimLastLine(props.content);
  }

  return props.content;
});

// 当前实际使用的内容（用于显示和复制 - 始终使用完整内容）
const activeContent = computed(() => {
  if (showOriginal.value) {
    return props.content;
  }
  return fixedContent.value ?? props.content;
});

// 切换显示原始/修复后内容
const toggleOriginal = async () => {
  showOriginal.value = !showOriginal.value;
  // 切换后重新渲染
  if (rendererReady) {
    requestDiagramRender(true);
  }
};

// 获取 attrs 以访问 data-node-status
const attrs = useAttrs();

// 获取节点状态
const nodeStatus = computed(() => {
  const status = attrs["data-node-status"] as "stable" | "pending" | undefined;
  return status || "stable";
});

const capture = inject(artifactScopeKey, undefined)?.capture;
const isDark = capture ? ref(capture.dark) : useTheme().isDark;
const containerRef = ref<HTMLElement | null>(null);
const mermaidRef = ref<HTMLElement | null>(null);
const copied = ref(false);
const error = ref<string>("");
const isExpanded = viewState.ref("isExpanded", false);
const showViewer = ref(false);
useRendererDisplayHold(showViewer);
const isRendering = ref(false);
const hasRendered = ref(false); // 是否至少成功渲染过一次
const layoutTask = useRendererLayoutTask(() => props.nodeId);
const lastRenderId = ref(0); // 用于并发控制

// 已显示过的静态图表按原高度占位，返回时仅在接近视口后重建 SVG。
// 首次显示、流式内容和截图渲染沿用立即渲染。
const RESTORE_MARGIN = 600;
const retainedHeight = viewState.ref<number | null>("height", null);
const waitingForViewport = ref(
  viewState.restored && retainedHeight.value !== null
);
const screenshotMode = inject<Readonly<Ref<boolean>>>(
  "screenshotMode",
  ref(false)
);
const deferRestore = computed(
  () =>
    waitingForViewport.value &&
    nodeStatus.value === "stable" &&
    !context?.isStreaming?.value &&
    !screenshotMode.value
);
const restorePlaceholderStyle = computed(() =>
  !hasRendered.value && !error.value && retainedHeight.value !== null
    ? {
        height: retainedHeight.value + "px",
        maxHeight: "none",
        boxSizing: "border-box" as const,
      }
    : undefined
);
// content-visibility 跳过的后代可能收不到 ResizeObserver 通知。
// SVG 写入、缩放和展开共用下一帧的补充测量，避免在异步渲染微任务内强制布局。
let measureFrame: number | undefined;
function rememberHeight() {
  if (measureFrame !== undefined || isUnmounted) return;
  measureFrame = requestAnimationFrame(() => {
    measureFrame = undefined;
    measureHeight();
  });
}
function measureHeight() {
  if (
    !hasRendered.value ||
    error.value ||
    nodeStatus.value !== "stable" ||
    !containerRef.value?.isConnected
  )
    return;
  const height = containerRef.value.getBoundingClientRect().height;
  if (height > 0) retainedHeight.value = height;
}

let visibilityObserver: IntersectionObserver | undefined;
let sizeObserver: ResizeObserver | undefined;
let restoreFrame: number | undefined;
const viewport = inject(rendererViewportKey, undefined);

// Observer delivery may wait for the next interactive frame in a background WebView.
// Check after layout and scroll/resize changes so reading diagrams are ready without input.
function checkRestoredViewport() {
  restoreFrame = undefined;
  if (isUnmounted || !waitingForViewport.value || !containerRef.value) return;
  const root = viewport?.value;
  const area = root?.getBoundingClientRect() ?? {
    top: 0,
    bottom: innerHeight,
    left: 0,
    right: innerWidth,
  };
  const box = containerRef.value.getBoundingClientRect();
  if (
    box.width > 0 &&
    box.height > 0 &&
    box.bottom > area.top - RESTORE_MARGIN &&
    box.top < area.bottom + RESTORE_MARGIN &&
    box.right > area.left &&
    box.left < area.right
  ) {
    void resumeDiagram();
  }
}

function scheduleViewportCheck() {
  if (!isUnmounted && waitingForViewport.value && restoreFrame === undefined) {
    restoreFrame = requestAnimationFrame(checkRestoredViewport);
  }
}

function stopViewportTracking() {
  if (restoreFrame !== undefined) cancelAnimationFrame(restoreFrame);
  restoreFrame = undefined;
  visibilityObserver?.disconnect();
  visibilityObserver = undefined;
  window.removeEventListener("scroll", scheduleViewportCheck, true);
  window.removeEventListener("resize", scheduleViewportCheck);
}

function resumeDiagram() {
  waitingForViewport.value = false;
  stopViewportTracking();
  return renderDiagram();
}

// 缩放控制
const scaleMin = 0.5;
const scaleMax = 2.0;
const scaleStep = 0.1;
const defaultScale = 1.0;
const currentScale = viewState.ref("currentScale", 1.0);

let rendererReady = false;
let renderCleanup: (() => void) | null = null;
let displayedDiagram: { content: string; dark: boolean } | undefined;

// 复制代码
const copyCode = async () => {
  try {
    // 复制当前显示的代码
    await getBrowserClipboard().writeText(activeContent.value);
    copied.value = true;
    customMessage.success(
      showOriginal.value ? "已复制原始代码" : "已复制修复后的代码"
    );
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copied.value = false;
      copiedTimer = null;
    }, 2000);
  } catch (err) {
    errorHandler.error(err, "复制失败");
  }
};

// 缩放控制
const increaseScale = () => {
  const newScale = Math.min(scaleMax, currentScale.value + scaleStep);
  currentScale.value = Math.round(newScale * 10) / 10;
  applyScale();
};

const decreaseScale = () => {
  const newScale = Math.max(scaleMin, currentScale.value - scaleStep);
  currentScale.value = Math.round(newScale * 10) / 10;
  applyScale();
};

const resetScale = () => {
  currentScale.value = defaultScale;
  applyScale();
};

const applyScale = () => {
  if (!mermaidRef.value) return;
  const svg = mermaidRef.value.querySelector("svg");
  if (svg) {
    // zoom 同步改变布局尺寸，让滚动范围覆盖完整图表。
    svg.style.setProperty("--mermaid-scale", String(currentScale.value));
    rememberHeight();
  }
};

// 下载 SVG
const downloadSvg = () => {
  try {
    if (!mermaidRef.value) return;

    const svg = mermaidRef.value.querySelector("svg");
    if (!svg) {
      customMessage.warning("没有可下载的图表");
      return;
    }

    // 克隆 SVG，导出时保留图表原始尺寸
    const clonedSvg = svg.cloneNode(true) as SVGElement;
    clonedSvg.style.removeProperty("--mermaid-scale");

    const svgData = new XMLSerializer().serializeToString(clonedSvg);
    const blob = new Blob([svgData], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.download = `mermaid-diagram-${Date.now()}.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    URL.revokeObjectURL(url);
    customMessage.success("SVG 已下载");
  } catch (err) {
    errorHandler.error(err, "下载失败");
  }
};

// 展开/折叠
const toggleExpand = async () => {
  isExpanded.value = !isExpanded.value;
  await nextTick();
  rememberHeight();
};

// 打开交互式查看器
const openViewer = () => {
  showViewer.value = true;
};

/**
 * 尝试用指定内容渲染图表（不进行修复尝试）
 * @returns 渲染结果和错误信息
 */
const renderDiagramWithContent = async (
  content: string
): Promise<{ success: boolean; error?: any }> => {
  if (isUnmounted || !rendererReady || !mermaidRef.value)
    return { success: false };

  const dark = isDark.value;
  // Closure often publishes exactly the last complete lines already on screen.
  // Keep the live SVG, but still record its final layout for viewport recovery.
  if (
    nodeStatus.value === "stable" &&
    displayedDiagram &&
    (displayedDiagram.content === content ||
      displayedDiagram.content === content + "\n") &&
    displayedDiagram.dark === dark &&
    mermaidRef.value.firstElementChild
  ) {
    rememberHeight();
    return { success: true };
  }

  const currentRenderId = lastRenderId.value;
  const isCurrent = () =>
    !isUnmounted && currentRenderId === lastRenderId.value;

  try {
    const result = await renderMermaid({
      content,
      dark,
      isCurrent,
    });
    if (!result || !isCurrent()) return { success: false };
    const { svg } = result;

    // 渲染成功，清理之前的状态
    if (renderCleanup) {
      renderCleanup();
      renderCleanup = null;
    }

    // 清空容器并插入新 SVG
    if (mermaidRef.value) {
      mermaidRef.value.innerHTML = svg;
      displayedDiagram = { content, dark };

      // 应用当前缩放
      await nextTick();
      if (!isCurrent()) return { success: false };
      applyScale();

      // 保存清理函数
      renderCleanup = () => {
        if (mermaidRef.value) {
          mermaidRef.value.innerHTML = "";
        }
      };

      // 标记渲染成功
      hasRendered.value = true;
      error.value = ""; // 只有成功了才清空错误
      await nextTick();
      if (!isCurrent()) return { success: false };
      rememberHeight();
    }

    return { success: true };
  } catch (err) {
    return { success: false, error: err };
  }
};

// 渲染图表（带自动修复机制）
const renderDiagram = async () => {
  if (isUnmounted || !rendererReady || deferRestore.value) return;
  if (nodeStatus.value === "pending") lastStreamRenderAt = performance.now();

  // 记录当前的渲染 ID，用于并发控制
  const currentRenderId = ++lastRenderId.value;
  const settleLayout = layoutTask.begin();

  try {
    isRendering.value = true;
    // 开始新一轮渲染尝试时，如果是稳定状态，先清空旧错误
    if (nodeStatus.value === "stable") {
      error.value = "";
    }

    // 等待 DOM 更新，确保 mermaidRef 已经绑定到新的元素
    await nextTick();

    // 如果已经有新的渲染请求，取消当前的
    if (currentRenderId !== lastRenderId.value) return;

    if (!mermaidRef.value) {
      return;
    }

    // 获取用于渲染的内容（在流式状态下会削掉最后一行）
    const contentToRender = renderableContent.value;

    // 如果用户选择显示原始内容，直接用处理后的原始内容渲染
    if (showOriginal.value) {
      const { success, error: renderError } =
        await renderDiagramWithContent(contentToRender);
      if (isUnmounted || currentRenderId !== lastRenderId.value) return;
      if (!success && nodeStatus.value === "stable") {
        error.value =
          renderError instanceof Error
            ? renderError.message
            : String(renderError || "原始代码渲染失败");

        // 渲染失败且已稳定，清理旧的 SVG 内容
        if (mermaidRef.value) {
          mermaidRef.value.innerHTML = "";
        }
      }
      return;
    }

    // 如果已经有修复后的代码，直接用它渲染，不再尝试原始代码
    // 这样可以避免切换显示模式时丢失修复状态
    if (fixedContent.value !== null) {
      const { success, error: fixedError } =
        await renderDiagramWithContent(contentToRender);

      // 检查并发
      if (currentRenderId !== lastRenderId.value) return;

      if (success) {
        return;
      }

      // 修复后的代码渲染失败
      if (nodeStatus.value === "stable") {
        error.value =
          fixedError instanceof Error
            ? fixedError.message
            : String(fixedError || "修复后的代码渲染失败");

        if (mermaidRef.value) {
          mermaidRef.value.innerHTML = "";
        }
      }
      return;
    }

    // 步骤 1: 没有修复记录时，先尝试用原始代码渲染
    const { success: originalSuccess, error: originalError } =
      await renderDiagramWithContent(contentToRender);

    // 检查并发
    if (currentRenderId !== lastRenderId.value) return;

    if (originalSuccess) {
      // 原始代码渲染成功，无需修复
      return;
    }

    // 步骤 2: 原始代码渲染失败，尝试修复
    // 注意：修复应该基于 contentToRender（如果是 pending 状态，这是已裁剪的内容），而不是 props.content
    const fixed = fixMermaidCode(contentToRender);

    // 如果修复后的代码和原始代码相同，说明修复器没有做任何改动
    // 这种情况下不需要再次尝试渲染
    if (fixed === contentToRender) {
      // 修复器无法修复，在 stable 状态下显示错误
      if (nodeStatus.value === "stable") {
        error.value =
          originalError instanceof Error
            ? originalError.message
            : String(originalError || "Mermaid 语法错误，自动修复无效");

        // 渲染失败且已稳定，清理旧的 SVG 内容
        if (mermaidRef.value) {
          mermaidRef.value.innerHTML = "";
        }
      }
      return;
    }

    // 步骤 3: 尝试用修复后的代码渲染
    const { success: fixedSuccess, error: fixedError } =
      await renderDiagramWithContent(fixed);

    // 检查并发
    if (currentRenderId !== lastRenderId.value) return;

    // 无论成功与否，只要尝试了修复且代码不同，就记录下来
    // 这样用户在修复失败时也能切换查看修复前后的差异
    fixedContent.value = fixed;

    if (fixedSuccess) {
      return;
    }

    // 步骤 4: 修复后仍然失败
    if (nodeStatus.value === "stable") {
      error.value =
        fixedError instanceof Error
          ? fixedError.message
          : String(fixedError || "Mermaid 语法错误，自动修复后仍无法渲染");

      // 渲染失败且已稳定，清理旧的 SVG 内容
      if (mermaidRef.value) {
        mermaidRef.value.innerHTML = "";
      }
    }
  } catch (err: any) {
    // 检查并发
    if (currentRenderId !== lastRenderId.value) return;

    // 只有在 stable 状态下才显示错误
    if (nodeStatus.value === "stable") {
      errorHandler.handle(err, {
        userMessage: "Mermaid 渲染失败",
        showToUser: false,
        level: ErrorLevel.WARNING,
        context: { diagramContent: props.content },
      });
      error.value = err?.message || "未知错误";
    }
  } finally {
    settleLayout();
    if (currentRenderId === lastRenderId.value) {
      isRendering.value = false;
    }
  }
};

// Coalesce streaming diagrams while preserving the last successful SVG.
const STREAM_RENDER_INTERVAL = 300;
let streamRenderTimer: ReturnType<typeof setTimeout> | undefined;
let lastStreamRenderAt = -Infinity;
function cancelStreamRender() {
  if (streamRenderTimer !== undefined) clearTimeout(streamRenderTimer);
  streamRenderTimer = undefined;
}
function requestDiagramRender(immediate = false) {
  cancelStreamRender();
  // In-flight SVG belongs to the preceding input even while the newest input waits.
  lastRenderId.value++;
  const render = () => {
    streamRenderTimer = undefined;
    if (isUnmounted || !rendererReady) return;
    lastStreamRenderAt = performance.now();
    void resumeDiagram();
  };
  const delay = lastStreamRenderAt + STREAM_RENDER_INTERVAL - performance.now();
  if (
    immediate ||
    nodeStatus.value === "stable" ||
    screenshotMode.value ||
    delay <= 0
  )
    render();
  else streamRenderTimer = setTimeout(render, delay);
}

// 主题配置与对应的渲染任务由共享运行时串行处理。
watch(isDark, () => {
  if (rendererReady && !deferRestore.value) requestDiagramRender(true);
});
watch([screenshotMode, () => context?.isStreaming?.value], () => {
  if (rendererReady && screenshotMode.value) requestDiagramRender(true);
  else if (rendererReady && waitingForViewport.value && !deferRestore.value) {
    void resumeDiagram();
  }
});

// 监听内容和状态变化
watch(
  [() => props.content, () => attrs["data-node-status"]],
  ([newContent, newStatus], [oldContent, oldStatus]) => {
    if (!rendererReady) return;

    // 内容变化时，重置修复状态和显示原始状态
    if (newContent !== oldContent) {
      fixedContent.value = null;
      showOriginal.value = false;
    }

    // Partial last-line edits have the same renderable diagram.
    if (
      newStatus === "pending" &&
      oldStatus === "pending" &&
      trimLastLine(String(newContent)) === trimLastLine(String(oldContent))
    )
      return;
    if (newContent !== oldContent || newStatus !== oldStatus) {
      requestDiagramRender();
    }
  }
);

onMounted(() => {
  rendererReady = true;
  if (containerRef.value && typeof ResizeObserver !== "undefined") {
    sizeObserver = new ResizeObserver(([entry]) => {
      if (
        !entry ||
        !hasRendered.value ||
        error.value ||
        nodeStatus.value !== "stable" ||
        !entry.target.isConnected
      )
        return;
      const height =
        entry.borderBoxSize?.[0]?.blockSize ??
        entry.target.getBoundingClientRect().height;
      if (height > 0) retainedHeight.value = height;
    });
    sizeObserver.observe(containerRef.value, { box: "border-box" });
  }
  if (
    deferRestore.value &&
    containerRef.value &&
    typeof IntersectionObserver !== "undefined"
  ) {
    visibilityObserver = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !isUnmounted) void resumeDiagram();
      },
      // scrollMargin 扩大消息滚动容器的预热区；旧运行时仍可在进入视口时恢复。
      {
        rootMargin: `${RESTORE_MARGIN}px`,
        scrollMargin: `${RESTORE_MARGIN}px`,
      } as IntersectionObserverInit
    );
    visibilityObserver.observe(containerRef.value);
    window.addEventListener("scroll", scheduleViewportCheck, {
      passive: true,
      capture: true,
    });
    window.addEventListener("resize", scheduleViewportCheck, { passive: true });
    scheduleViewportCheck();
  } else {
    void resumeDiagram();
  }
});

onBeforeUnmount(() => {
  isUnmounted = true;
  if (measureFrame !== undefined) cancelAnimationFrame(measureFrame);
  measureFrame = undefined;
  lastRenderId.value++;
  cancelStreamRender();
  stopViewportTracking();
  sizeObserver?.disconnect();

  if (hoverTimer) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
  if (copiedTimer) {
    clearTimeout(copiedTimer);
    copiedTimer = null;
  }
  if (renderCleanup) {
    renderCleanup();
    renderCleanup = null;
  }
  if (mermaidRef.value) {
    mermaidRef.value.innerHTML = "";
  }
  rendererReady = false;
});
</script>

<style scoped>
.mermaid-node {
  margin: 12px 0;
  border-radius: 6px;
  border: var(--border-width) solid var(--border-color);
  background-color: var(--card-bg);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  position: relative;
}

/* 无边框模式样式 */
.mermaid-node.seamless-mode {
  border: none;
  background-color: transparent;
  margin: 8px 0;
  overflow: visible; /* 允许 Header 溢出 */
}

.mermaid-node.seamless-mode .mermaid-container {
  border-radius: 6px;
  border: var(--border-width) solid var(--border-color);
  max-height: none;
}

.mermaid-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background-color: var(--code-block-bg, var(--card-bg));
  border-bottom: var(--border-width) solid var(--border-color);
  flex-shrink: 0;
}

/* 悬浮 Header 模式 */
.mermaid-header.floating {
  position: absolute;
  top: -40px; /* 移到上方 */
  height: 40px;
  left: 0;
  right: 0;
  padding: 0 8px 4px 8px; /* 底部留一点空隙 */
  background-color: transparent;
  border-bottom: none;
  pointer-events: none; /* 让鼠标穿透空白区域 */
  z-index: 10;
  justify-content: flex-end; /* 靠右对齐 */
  align-items: flex-end; /* 底部对齐 */
}

.mermaid-header.floating .language-info {
  display: none; /* 隐藏语言标签 */
}

.mermaid-header.floating .header-actions {
  background-color: var(--container-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  padding: 4px;
  box-shadow: var(--el-box-shadow-light);
  pointer-events: auto; /* 恢复按钮点击 */
  opacity: 0;
  transform: translateY(5px);
  transition: all 0.2s ease-in-out;
  position: relative; /* 用于伪元素定位 */
}

/* 桥接层：增加一个透明的伪元素，填补 Header 和内容之间的缝隙，防止鼠标移出时状态丢失 */
.mermaid-header.floating .header-actions::after {
  content: "";
  position: absolute;
  bottom: -15px; /* 向下延伸 */
  left: 0;
  right: 0;
  height: 20px;
  background: transparent;
  z-index: -1;
}

.mermaid-node.hovered .mermaid-header.floating .header-actions {
  opacity: 1;
  transform: translateY(0);
}

.language-info {
  display: flex;
  align-items: center;
  gap: 8px;
}

.language-tag {
  font-size: 12px;
  font-weight: 500;
  color: var(--el-text-color-secondary);
  text-transform: uppercase;
}
.fix-indicator {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: none;
  border-radius: 6px;
  background-color: color-mix(
    in srgb,
    var(--el-color-success) 12%,
    transparent
  );
  color: var(--el-color-success);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  margin-right: 4px;
}

.fix-indicator:hover {
  background-color: color-mix(
    in srgb,
    var(--el-color-success) 18%,
    transparent
  );
  transform: translateY(-1px);
}

.fix-indicator.showing-original {
  background-color: color-mix(
    in srgb,
    var(--el-color-warning) 12%,
    transparent
  );
  color: var(--el-color-warning);
}

.fix-indicator.showing-original:hover {
  background-color: color-mix(
    in srgb,
    var(--el-color-warning) 18%,
    transparent
  );
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background-color: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  transition: all 0.15s cubic-bezier(0.4, 0, 0.2, 1);
  position: relative;
  overflow: hidden;
}

.action-btn::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 6px;
  background-color: var(--el-fill-color);
  opacity: 0;
  transition: opacity 0.15s cubic-bezier(0.4, 0, 0.2, 1);
}

.action-btn:hover:not(:disabled) {
  color: var(--el-text-color-primary);
  transform: translateY(-1px);
}

.action-btn:hover:not(:disabled)::before {
  opacity: 1;
}

.action-btn:active:not(:disabled) {
  transform: translateY(0);
  transition-duration: 0.05s;
}

.action-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.action-btn-active {
  background-color: var(--el-color-primary);
  color: var(--el-color-white);
}

.action-btn-active::before {
  display: none;
}

.action-btn-active:hover:not(:disabled) {
  background-color: rgba(var(--el-color-primary-rgb), 0.7);
  color: var(--el-color-white);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
}

/* 保持正常文档流，长图的起点和终点都应处于可滚动范围内。 */
.mermaid-container {
  padding: 16px;
  background-color: var(--code-block-bg, var(--card-bg));
  overflow: auto;
  min-height: 100px;
  max-height: 500px;
  transition: max-height 0.3s ease-in-out;
}

.mermaid-container.expanded {
  max-height: none;
}

.mermaid-svg {
  width: 100%;
}

/* Mermaid SVG 样式适配 */
.mermaid-svg :deep(svg) {
  display: block;
  max-width: calc(100% * var(--mermaid-scale, 1));
  height: auto;
  margin: 0 auto;
  zoom: var(--mermaid-scale, 1);
}

/* 百分比宽度需补偿 zoom 的包含块缩放，保持放大比例。 */
.mermaid-svg :deep(svg[width="100%"]) {
  width: calc(100% * var(--mermaid-scale, 1));
}

.mermaid-error {
  width: 100%;
  padding: 16px;
  background-color: color-mix(in srgb, var(--el-color-danger) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--el-color-danger) 30%, transparent);
  border-radius: 6px;
  color: var(--el-color-danger);
}

.error-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 8px;
}

.error-message {
  font-size: 13px;
  margin-bottom: 12px;
  color: var(--el-text-color-regular);
}

.error-details {
  margin-top: 8px;
}

.error-details summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  user-select: none;
}

.error-details summary:hover {
  color: var(--el-text-color-primary);
}

.error-code {
  margin-top: 8px;
  padding: 12px;
  background-color: var(--el-fill-color);
  border-radius: 4px;
  font-size: 12px;
  font-family: "Consolas", "Monaco", monospace;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.mermaid-pending {
  width: 100%;
  padding: 32px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--el-text-color-secondary);
}

.pending-icon {
  color: var(--el-color-primary);
  display: flex;
  align-items: center;
  justify-content: center;
}

.pending-icon .animate-spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.pending-text {
  font-size: 13px;
}
</style>
