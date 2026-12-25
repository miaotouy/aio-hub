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
    class="markdown-code-block"
    :class="{
      'seamless-mode': seamless,
      hovered: isHovered,
      'no-cv': seamless && viewMode === 'preview',
    }"
    v-bind="$attrs"
    @mouseenter="handleMouseEnter"
    @mouseleave="handleMouseLeave"
  >
    <!-- 头部组件 -->
    <CodeBlockHeader
      :language="language"
      :view-mode="viewMode"
      :is-html="isHtml"
      :is-expanded="isExpanded"
      :word-wrap-enabled="wordWrapEnabled"
      :copied="copied"
      :code-font-size="codeFontSize"
      :code-font-min="codeFontMin"
      :code-font-max="codeFontMax"
      :default-code-font-size="defaultCodeFontSize"
      :font-baseline-ready="fontBaselineReady"
      :token-count="tokenCount"
      :show-token-count="!!context?.showTokenCount?.value"
      :content-length="content.length"
      :closed="closed"
      :seamless="seamless"
      :is-hovered="isHovered"
      @toggle-view-mode="toggleViewMode"
      @open-dialog-preview="openDialogPreview"
      @decrease-font="decreaseCodeFont"
      @reset-font="resetCodeFont"
      @increase-font="increaseCodeFont"
      @toggle-word-wrap="wordWrapEnabled = !wordWrapEnabled"
      @copy-code="copyCode"
      @toggle-expand="isExpanded = !isExpanded"
    />

    <!-- 代码查看器组件 -->
    <template v-if="viewMode === 'code'">
      <div class="code-preview-block">
        <CodeMirrorSourceViewer
          :node-id="nodeId"
          :content="content"
          :language="language"
          :is-expanded="isExpanded"
          :code-font-size="codeFontSize"
          :word-wrap-enabled="wordWrapEnabled"
          :closed="closed"
          @ready="handleEditorReady"
        />
      </div>
    </template>

    <!-- HTML 预览区域 (内嵌) -->
    <div v-if="viewMode === 'preview'" class="html-preview-container">
      <HtmlInteractiveViewer
        v-if="!shouldFreeze"
        :content="processedHtmlContent"
        :immediate="closed"
        auto-height
        :seamless="seamless"
        @content-hover="handleContentHover"
      />
      <div v-else class="html-preview-frozen">
        <div class="frozen-tip">
          <span class="tip-text">{{ freezeReason }}</span>
          <el-button
            v-if="!showDialog"
            size="small"
            type="primary"
            @click="manualActive = true"
          >
            恢复预览
          </el-button>
          <el-button
            v-else
            size="small"
            type="primary"
            @click="showDialog = false"
          >
            关闭弹窗以恢复
          </el-button>
        </div>
      </div>
    </div>
  </div>

  <!-- 弹窗预览 -->
  <BaseDialog
    v-if="showDialog"
    v-model="showDialog"
    title="HTML 预览"
    width="90%"
    height="85vh"
  >
    <HtmlInteractiveViewer :content="processedHtmlContent" :immediate="true" />
  </BaseDialog>
</template>

<script setup lang="ts">
import { getBrowserClipboard } from "@/platform/browser";

import {
  useRendererNodeState,
  useRendererDisplayHold,
} from "../../composables/useRendererViewState";
import { ref, computed, watch, onMounted, onBeforeUnmount, inject } from "vue";
import { useThrottleFn } from "@vueuse/core";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import HtmlInteractiveViewer from "../HtmlInteractiveViewer.vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import {
  RICH_TEXT_CONTEXT_KEY,
  type RichTextContext,
} from "../../../../shared/rich-text/types";
import { calculatorProxy } from "@/tools/token-calculator/worker/calculator.proxy";

// 导入拆分出的组件
import CodeBlockHeader from "./code-block/CodeBlockHeader.vue";
import CodeMirrorSourceViewer from "./code-block/CodeMirrorSourceViewer.vue";

defineOptions({
  inheritAttrs: false,
});

const props = withDefaults(
  defineProps<{
    nodeId: string;
    content: string;
    language?: string;
    closed?: boolean;
    seamless?: boolean;
    defaultExpanded?: boolean;
    generationMeta?: {
      modelId?: string;
      [key: string]: any;
    };
  }>(),
  {
    seamless: undefined,
    defaultExpanded: undefined,
  }
);

const errorHandler = createModuleErrorHandler(
  "tools/rich-text-renderer/components/nodes/CodeBlockNode.vue"
);

// 注入上下文以获取全局设置
const context = inject<RichTextContext>(RICH_TEXT_CONTEXT_KEY);
const defaultRenderHtml = context?.defaultRenderHtml;
const seamlessMode = context?.seamlessMode;
const resolveAsset = context?.resolveAsset;

// 手动激活状态（用于覆盖冻结逻辑）
const manualActive = ref(false);

// 冻结状态
const shouldFreeze = computed(() => {
  if (showDialog.value) return true;
  if (manualActive.value) return false;
  return context?.shouldFreeze?.value ?? false;
});

const freezeReason = computed(() => {
  if (showDialog.value) return "HTML 预览已在独立窗口中运行";
  return "HTML 预览已冻结以节流性能";
});

// 经过资产转换后的内容（用于 HTML 预览）
const processedHtmlContent = computed(() => {
  if (isHtml.value && resolveAsset) {
    return resolveAsset(props.content);
  }
  return props.content;
});

// 无边框模式：优先使用 prop，其次使用上下文
const seamless = computed(() => {
  if (props.seamless !== undefined) {
    return props.seamless;
  }
  return seamlessMode?.value ?? false;
});

// 监听无边框模式变化，自动切换到预览模式
watch(seamless, (isSeamless) => {
  // 无边框模式通常用于显式预览，但这里我们也遵循“必须是完整 HTML 页面”的原则
  // 且必须尊重全局的自动预览开关
  if (
    isSeamless &&
    defaultRenderHtml?.value &&
    isHtml.value &&
    (isFullHtmlPage.value || props.language?.toLowerCase() === "svg")
  ) {
    viewMode.value = "preview";
  }
});

// 视图模式
const viewState = useRendererNodeState(() => props.nodeId, "code");
const viewMode = viewState.ref<"code" | "preview">("viewMode", "code");
const showDialog = ref(false);
useRendererDisplayHold(showDialog);

// 判断是否为 HTML
const isHtml = computed(() => {
  const lang = props.language?.toLowerCase();
  return lang === "html" || lang === "xml" || lang === "svg";
});

// 判断是否为完整的 HTML 页面声明
const isFullHtmlPage = computed(() => {
  if (!props.content) return false;
  // 优化：流式场景下只需检测前几行内容（前 200 个字符足以包含 doctype 或 html 标签）
  const head = props.content.slice(0, 200).trim().toLowerCase();
  return head.startsWith("<!doctype") || head.includes("<html");
});

// 是否满足自动预览的条件
const isAutoPreviewable = computed(() => {
  const lang = props.language?.toLowerCase();
  return isHtml.value && (isFullHtmlPage.value || lang === "svg");
});

const lastAutoPreviewDefault = viewState.ref(
  "autoPreviewDefault",
  !!defaultRenderHtml?.value
);
let restoringAutoPreview =
  viewState.restored &&
  !(defaultRenderHtml?.value && !lastAutoPreviewDefault.value);
// 监听内容变化，实现流式输出过程中的自动预览切换
watch(
  [isAutoPreviewable, () => defaultRenderHtml?.value],
  ([canPreview, shouldAutoRender]) => {
    lastAutoPreviewDefault.value = !!shouldAutoRender;
    if (restoringAutoPreview) {
      restoringAutoPreview = false;
      return;
    }
    // 仅当开启了自动预览开关，且当前还是代码模式时，才尝试自动切换。
    // 将全局开关纳入依赖，确保设置变更能作用于已挂载的代码块。
    if (canPreview && shouldAutoRender && viewMode.value === "code") {
      viewMode.value = "preview";
    }
  },
  { immediate: true }
);

// 悬停状态管理
const isHovered = ref(false);
let hoverTimer: ReturnType<typeof setTimeout> | null = null;
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

const handleMouseEnter = () => {
  if (hoverTimer) clearTimeout(hoverTimer);
  isHovered.value = true;
};

const handleMouseLeave = () => {
  hoverTimer = setTimeout(() => {
    isHovered.value = false;
  }, 100);
};

const handleContentHover = (hover: boolean) => {
  if (hover) {
    handleMouseEnter();
  }
};

// 切换视图模式
const toggleViewMode = () => {
  viewMode.value = viewMode.value === "code" ? "preview" : "code";
};

// 打开弹窗预览
const openDialogPreview = () => {
  showDialog.value = true;
};

// 复制状态
const copied = ref(false);

// 换行状态
const wordWrapEnabled = viewState.ref("wordWrapEnabled", false);

// 字体大小控制
const codeFontMin = 10;
const codeFontMax = 36;
const codeFontStep = 1;
const defaultCodeFontSize = viewState.ref<number>("defaultCodeFontSize", 14);
const codeFontSize = viewState.ref<number>("codeFontSize", 14);
const fontBaselineReady = computed(() => {
  return codeFontSize.value > 0 && defaultCodeFontSize.value > 0;
});

// 展开状态
const defaultExpanded = computed(
  () =>
    props.defaultExpanded ?? context?.defaultCodeBlockExpanded?.value ?? false
);
const previousExpandedDefault = viewState.ref(
  "expandedDefault",
  defaultExpanded.value
);
const isExpanded = viewState.ref("isExpanded", defaultExpanded.value);
if (previousExpandedDefault.value !== defaultExpanded.value)
  isExpanded.value = defaultExpanded.value;
previousExpandedDefault.value = defaultExpanded.value;

watch(defaultExpanded, (expanded) => {
  previousExpandedDefault.value = expanded;
  isExpanded.value = expanded;
});

const tokenCount = ref<number>(0);

/**
 * 计算 Token 数
 */
const updateTokenCount = useThrottleFn(async () => {
  if (!context?.showTokenCount?.value || !props.content) {
    return;
  }

  try {
    const modelId = props.generationMeta?.modelId || "gpt-4o";
    const result = await calculatorProxy.calculateTokens(
      props.content,
      modelId
    );
    tokenCount.value = result.count;
  } catch (error) {
    console.warn("[CodeBlockNode] Token calculation failed", error);
  }
}, 1000);

// 监听 content 变化更新 token
watch(
  () => props.content,
  () => {
    if (context?.showTokenCount?.value) {
      updateTokenCount();
    }
  },
  { immediate: true }
);

// 监听开关变化
watch(
  () => context?.showTokenCount?.value,
  (show) => {
    if (show) {
      updateTokenCount();
    }
  }
);

// 复制代码
const copyCode = async () => {
  try {
    await getBrowserClipboard().writeText(props.content);
    copied.value = true;
    customMessage.success("代码已复制");
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copied.value = false;
      copiedTimer = null;
    }, 2000);
  } catch (error) {
    errorHandler.error(error, "复制失败");
  }
};

const handleEditorReady = (fontSize: number) => {
  if (!viewState.restored) defaultCodeFontSize.value = fontSize;
  if (!viewState.restored) codeFontSize.value = fontSize;
};

// 字体大小调整
const increaseCodeFont = () => {
  codeFontSize.value = Math.min(codeFontMax, codeFontSize.value + codeFontStep);
};

const decreaseCodeFont = () => {
  codeFontSize.value = Math.max(codeFontMin, codeFontSize.value - codeFontStep);
};

const resetCodeFont = () => {
  codeFontSize.value = defaultCodeFontSize.value;
};

onMounted(() => {
  // 初始化逻辑（目前 watch 已覆盖自动预览逻辑）
});

onBeforeUnmount(() => {
  if (hoverTimer) {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  }
  if (copiedTimer) {
    clearTimeout(copiedTimer);
    copiedTimer = null;
  }
});
</script>

<style scoped>
.markdown-code-block {
  margin-block: var(--md-code-block-margin-block, 12px);
  border-radius: var(--md-code-block-border-radius, 6px);
  border: var(--border-width) solid
    var(--md-code-block-border-color, var(--border-color));
  background-color: var(--md-code-block-bg-color, var(--card-bg));
  box-shadow: var(--md-code-block-box-shadow, none);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  position: relative;
}

/* 无边框模式样式 */
.markdown-code-block.seamless-mode {
  border: none;
  background-color: transparent;
  margin: 8px 0;
  overflow: visible;
}

.markdown-code-block.seamless-mode .html-preview-container {
  border-top: none;
}

.code-preview-block {
  /* backdrop-filter: blur(var(--ui-blur, 10px)); */
  border-radius: 0 0 6px 6px;
}

.html-preview-container {
  min-height: 50px;
  height: auto;
  border-top: var(--border-width) solid var(--border-color);
}

.html-preview-frozen {
  padding: 40px 20px;
  background-color: var(--bg-color);
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 120px;
}

.frozen-tip {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  color: var(--text-color-light);
  font-size: 13px;
}

.frozen-tip .tip-text {
  opacity: 0.8;
}
</style>
