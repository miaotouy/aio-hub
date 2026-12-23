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
    ref="rootElement"
    class="rich-text-renderer"
    :class="{ 'rich-text-recyclable': suspendOnDeactivate }"
    :style="[cssVariables, suspendedStyle]"
    :data-render-pending="layoutState.pending.value ? '' : undefined"
    @click="handleExternalLinkClick($event, resources)"
    @auxclick="handleExternalLinkClick($event, resources)"
  >
    <template v-if="displayActive">
      <!-- AST 渲染模式（V1/V2 等） -->
      <AstNodeRenderer
        v-if="useAstRenderer"
        :nodes="ast"
        :disclosure-path="disclosureScope"
        :viewport-blocks="suspendOnDeactivate"
        :generation-meta="generationMeta"
        :enable-enter-animation="renderEnableAnimation"
      />
      <!-- 纯 markdown-it 渲染模式 -->
      <div
        v-else
        class="pure-markdown-renderer"
        v-resource-media="resources"
        v-html="htmlContent"
      />
      <slot name="after-content" />
    </template>
  </div>
</template>

<script setup lang="ts">
import {
  onMounted,
  onActivated,
  onDeactivated,
  onBeforeUnmount,
  watch,
  ref,
  shallowRef,
  computed,
  provide,
  inject,
} from "vue";
import { useThrottleFn } from "@vueuse/core";
import { useStreamStardust } from "./composables/useStreamStardust";
import type { StreamEffect } from "../../shared/rich-text/stream-effects";
import { createAstImageIndex } from "./utils/astImageIndex";
import {
  enableMessageFileLinks,
  messageResourcesKey,
  prepareResourceHtml,
  vResourceMedia,
  type MessageResources,
} from "./utils/messageResources";
import { handleExternalLinkClick } from "./utils/externalLinks";
import { provideRendererBlockMounting } from "./composables/useRendererBlockMounting";
import { provideRendererLayoutState } from "./composables/useRendererLayoutState";
import { useRendererDisplay } from "./composables/useRendererDisplay";
import {
  provideRendererViewState,
  provideRendererDisplayHolds,
  rendererHostActiveKey,
} from "./composables/useRendererViewState";
import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
import { artifactScopeKey } from "./composables/artifactScope";
import { useMarkdownAst } from "./composables/useMarkdownAst";
import { StreamProcessor } from "./core/StreamProcessor";
import { StreamProcessorV2 } from "./core/StreamProcessorV2";
import { StreamController } from "./core/StreamController";
import AstNodeRenderer from "./components/AstNodeRenderer.tsx";
import type {
  StreamSource,
  LlmThinkRule,
  RichTextRendererStyleOptions,
  MarkdownStyleOption,
  AstNode,
  RichTextContext,
} from "../../shared/rich-text/types";
import {
  RendererVersion,
  RICH_TEXT_CONTEXT_KEY,
} from "../../shared/rich-text/types";
import { transformVcpTextOutsideBatches } from "@/utils/vcpToolBatch";
import { applyRegexRules } from "@/tools/llm-chat/utils/chatRegexUtils";
import type { ChatRegexRule } from "@/shared/chat/chat-regex";
import type { ToolDisplayContext } from "@/shared/chat/tool-display";

/**
 * 防御性处理：检测裸 HTML 页面并自动包裹在代码块中
 * 解决模型不规范输出导致的 UI 爆破问题
 */
function wrapBareHtmlPage(text: string): string {
  if (!text) return text;

  // 1. 查找 <!DOCTYPE html 的位置
  const lowerText = text.toLowerCase();
  const doctypeIndex = lowerText.indexOf("<!doctype html");
  if (doctypeIndex === -1) {
    return text;
  }

  // 2. 检查是否已经处于代码块中
  // 简单启发式：检查 doctypeIndex 之前 ``` 的数量，如果是奇数则认为已在代码块内
  const textBefore = text.slice(0, doctypeIndex);
  const fenceMatches = textBefore.match(/```/g);
  if (fenceMatches && fenceMatches.length % 2 !== 0) {
    return text;
  }

  // 3. 执行包裹逻辑 (不再强制要求 <html> 标签，只要看到 DOCTYPE 就认为是裸页面)
  const htmlCloseIndex = lowerText.lastIndexOf("</html>");

  if (htmlCloseIndex !== -1 && htmlCloseIndex > doctypeIndex) {
    const beforeDoctype = text.slice(0, doctypeIndex);
    const htmlContent = text.slice(doctypeIndex, htmlCloseIndex + 7);
    const afterHtml = text.slice(htmlCloseIndex + 7);

    // 仅当 </html> 后面没有被包裹时才处理
    if (!afterHtml.trim().startsWith("```")) {
      return beforeDoctype + "```html\n" + htmlContent + "\n```" + afterHtml;
    }
  } else {
    // </html> 尚未出现，说明正在流式输出中
    // 我们在 DOCTYPE 前插入开启围栏
    const beforeDoctype = text.slice(0, doctypeIndex);
    const htmlContent = text.slice(doctypeIndex);
    return beforeDoctype + "```html\n" + htmlContent;
  }

  return text;
}

/**
 * 流式渲染时隐藏末尾尚未闭合的 HTML 标签片段。
 *
 * 这不会修改原始 buffer，只影响本帧交给 parser 的可见文本，避免 `<` / `<div`
 * 先按普通文本渲染、下一帧又变成 HTML 节点导致闪烁。
 */
function hideTrailingIncompleteHtmlTag(text: string): string {
  if (!text) return text;

  const lastOpenBracket = text.lastIndexOf("<");
  if (lastOpenBracket === -1) return text;

  const suffix = text.slice(lastOpenBracket);
  if (suffix.includes(">")) return text;

  if (suffix === "<" || suffix === "</") {
    return text.slice(0, lastOpenBracket);
  }

  const looksLikeHtmlTag =
    /^<\/?[a-zA-Z][a-zA-Z0-9:_-]*(?:[\s"'=:/.[\]#;,%+*(){}|?-].*)?$/.test(
      suffix
    ) ||
    /^<![a-zA-Z-][^<>]*$/.test(suffix) ||
    /^<\?[a-zA-Z][^<>]*$/.test(suffix);

  return looksLikeHtmlTag ? text.slice(0, lastOpenBracket) : text;
}

const props = withDefaults(
  defineProps<{
    /** Release display nodes while the KeepAlive host is inactive. Parser and source remain owned here. */
    suspendOnDeactivate?: boolean;
    content?: string;
    streamSource?: StreamSource;
    version?: RendererVersion; // 渲染器版本
    llmThinkRules?: LlmThinkRule[]; // LLM 思考节点规则配置
    styleOptions?: RichTextRendererStyleOptions; // 样式配置
    imageMaxWidth?: number;
    generationMeta?: any; // 生成元数据（用于计时）
    isStreaming?: boolean; // 是否处于流式传输中（用于控制思考块的闭合状态）
    defaultRenderHtml?: boolean; // 是否默认渲染 HTML 代码块
    seamlessMode?: boolean; // HTML 预览无边框模式
    defaultCodeBlockExpanded?: boolean; // 代码块默认展开
    defaultToolCallCollapsed?: boolean; // 工具调用默认折叠
    toolDisplay?: ToolDisplayContext;
    disclosureScope?: string;
    enableCdnLocalizer?: boolean; // 是否启用 CDN 资源本地化
    throttleMs?: number; // 节流时间（毫秒）
    enableEnterAnimation?: boolean; // 是否启用节点进入动画
    streamEffect?: StreamEffect; // 流式新增文字的装饰特效
    allowExternalScripts?: boolean; // 是否允许加载外部资源（如 CDN 脚本、样式）
    regexRules?: ChatRegexRule[]; // 正则表达式规则
    resources?: MessageResources;
    resolveAsset?: (content: string) => string; // 资产路径解析钩子
    renderFilePlaceholder?: RichTextContext["renderFilePlaceholder"];
    shouldFreeze?: boolean; // 是否冻结 HTML 预览
    allowDangerousHtml?: boolean; // 是否允许渲染危险的 HTML 标签
    showTokenCount?: boolean; // 是否显示 Token 计数
    smoothingEnabled?: boolean; // 是否启用流式平滑化（默认 true）
    throttleEnabled?: boolean; // 是否启用 AST 更新节流（默认 true）
    verboseLogging?: boolean; // 是否启用高级调试日志（默认 false，开启后会刷屏）
    safetyGuardEnabled?: boolean; // 是否启用渲染安全护栏（默认 true）
    vcpFuzzyModeEnabled?: boolean; // 是否启用仅显示侧的 VCP 围栏模糊恢复
  }>(),
  {
    version: RendererVersion.V2_CUSTOM_PARSER,
    isStreaming: false,
    defaultRenderHtml: false,
    seamlessMode: false,
    defaultCodeBlockExpanded: false,
    defaultToolCallCollapsed: false,
    enableCdnLocalizer: true,
    allowExternalScripts: false,
    enableEnterAnimation: true,
    streamEffect: "none",
    shouldFreeze: false,
    allowDangerousHtml: false,
    showTokenCount: false,
    smoothingEnabled: true,
    throttleEnabled: true,
    safetyGuardEnabled: true,
    vcpFuzzyModeEnabled: true,
    throttleMs: 80, // 默认 80ms 节流，避免打字机效果过于频繁
    llmThinkRules: () => [
      // 默认规则：标准 <think> 标签
      {
        id: "standard-think",
        kind: "xml_tag",
        tagName: "think",
        displayName: "AI 思考过程",
        collapsedByDefault: true,
      },
    ],
    styleOptions: () => ({}),
    regexRules: () => [],
  }
);

/**
 * 将样式配置转换为 CSS 变量
 */
const cssVariables = computed(() => {
  const vars: Record<string, string> = {};
  const opts = props.styleOptions;
  const imageMaxWidth = props.imageMaxWidth;
  if (imageMaxWidth && imageMaxWidth > 0 && Number.isFinite(imageMaxWidth)) {
    vars["--rich-text-image-max-width"] = `${imageMaxWidth}px`;
  }

  if (!opts) return vars;

  // 全局总开关：如果关闭则不生成任何 CSS 变量
  if (opts.globalEnabled === false) return vars;

  // 辅助函数：生成变量名并赋值
  const addVars = (prefix: string, style?: MarkdownStyleOption) => {
    if (!style) return;
    // 子项开关：如果 enabled 为 false，则跳过生成 CSS 变量
    if (style.enabled === false) return;
    if (style.color) vars[`--md-${prefix}-color`] = style.color;
    if (style.backgroundColor)
      vars[`--md-${prefix}-bg-color`] = style.backgroundColor;
    if (style.borderColor)
      vars[`--md-${prefix}-border-color`] = style.borderColor;
    if (style.fontWeight)
      vars[`--md-${prefix}-font-weight`] = String(style.fontWeight);
    if (style.fontStyle) vars[`--md-${prefix}-font-style`] = style.fontStyle;
    if (style.textDecoration)
      vars[`--md-${prefix}-text-decoration`] = style.textDecoration;
    if (style.textShadow) vars[`--md-${prefix}-text-shadow`] = style.textShadow;
    if (style.boxShadow) vars[`--md-${prefix}-box-shadow`] = style.boxShadow;
    if (style.borderRadius)
      vars[`--md-${prefix}-border-radius`] = style.borderRadius;
  };

  addVars("paragraph", opts.paragraph);
  addVars("strong", opts.strong);
  addVars("em", opts.em);
  addVars("strikethrough", opts.strikethrough);
  addVars("quote", opts.quote);
  addVars("blockquote", opts.blockquote);
  addVars("alert", opts.alert);
  addVars("inline-code", opts.inlineCode);
  addVars("link", opts.link);

  // 标题
  addVars("h1", opts.h1);
  addVars("h2", opts.h2);
  addVars("h3", opts.h3);
  addVars("h4", opts.h4);
  addVars("h5", opts.h5);
  addVars("h6", opts.h6);

  return vars;
});

provide(messageResourcesKey, props.resources);

// 是否使用 AST 渲染器（V1 / V2 等）
const useAstRenderer = computed(
  () =>
    props.version === RendererVersion.V1_MARKDOWN_IT ||
    props.version === RendererVersion.V2_CUSTOM_PARSER
);

// AST 状态
const {
  ast,
  enqueuePatch,
  emergencyShutdown,
  dispose: disposeMarkdownAst,
} = useMarkdownAst({
  throttleMs: () => props.throttleMs,
  throttleEnabled: () => props.throttleEnabled,
  verboseLogging: () => props.verboseLogging,
  safetyGuardEnabled: () => props.safetyGuardEnabled,
});

// 图片列表状态
const imageList = ref<string[]>([]);

const imageIndex = createAstImageIndex();
const extractImages = (nodes: AstNode[]): string[] => {
  const { images, truncated } = imageIndex.collect(nodes);
  if (truncated) {
    console.warn(
      "[RichTextRenderer] Image extraction stopped: node count exceeded 100000"
    );
  }
  return images;
};

/**
 * 节流版的图片提取函数
 * 避免在流式输出过程中频繁深度遍历 AST 导致性能下降
 */
const throttledUpdateImageList = useThrottleFn((nodes: AstNode[]) => {
  imageList.value = extractImages(nodes);
}, 1000);

// 监听 AST 变化，更新图片列表
// 性能优化：移除 deep: true，改用 shallowRef 的引用变化检测
watch(
  ast,
  (newAst) => {
    if (useAstRenderer.value) {
      // 降级模式检测：如果 AST 只有一个 alert 节点且是警告类型，说明已降级
      if (
        newAst.length === 1 &&
        newAst[0].type === "alert" &&
        newAst[0].props.alertType === "warning"
      ) {
        // 触发紧急停止，清理所有异步操作
        emergencyShutdown();
        imageList.value = [];
        return;
      }

      // 在流式传输中，使用节流更新
      if (props.isStreaming) {
        throttledUpdateImageList(newAst);
      } else {
        // 非流式状态下，立即更新一次以确保准确性
        imageList.value = extractImages(newAst);
      }
    }
  }
  // 移除 { deep: true }，因为 ast 是 shallowRef，引用变化即可触发
);

// 内部流式状态跟踪
const internalIsStreaming = ref(false);

/**
 * 流式结束后的动画禁用标志
 *
 * 核心原理：
 * 在流式传输过程中，新节点需要播放入场动画。
 * 但一旦流式结束（finalize），整个内容已固化，后续不再有新节点产生。
 * 此时我们必须【永久禁用】该渲染器实例的入场动画（直到下一次重新开始流式）。
 *
 * 如果像之前那样仅临时禁用 100ms 然后恢复，会导致：
 * 1. 结束时临时禁用 -> 节点移除 .rich-text-node 类
 * 2. 100ms 后恢复 -> 节点重新加上 .rich-text-node 类
 * 3. 浏览器检测到类被重新加上 -> 触发所有已有节点重新播放一遍入场动画！
 *
 * 因此，流式结束后保持禁用状态，能彻底消除总刷新及后续任何更新带来的动画重播和闪烁。
 */
const animationDisabledAfterStreaming = ref(false);

const rootElement = ref<HTMLElement | null>(null);
const localHostActive = ref(true);
const inheritedHostActive = inject(rendererHostActiveKey, undefined);
const hostActive = computed(
  () => localHostActive.value && (inheritedHostActive?.value ?? true)
);
const held = provideRendererDisplayHolds();
const layoutState = provideRendererLayoutState();
const {
  active: displayActive,
  style: suspendedStyle,
  hasResumed,
} = useRendererDisplay({
  root: rootElement,
  hostActive,
  enabled: () => !!props.suspendOnDeactivate,
  live: () => !!props.isStreaming || internalIsStreaming.value,
  held,
  pending: layoutState.pending,
  revision: () => [
    props.content,
    props.version,
    props.styleOptions,
    props.llmThinkRules,
    props.regexRules,
    props.defaultRenderHtml,
    props.defaultCodeBlockExpanded,
    props.defaultToolCallCollapsed,
    props.toolDisplay,
    props.seamlessMode,
    props.shouldFreeze,
  ],
});
const viewState = provideRendererViewState(displayActive);
provideRendererBlockMounting({
  root: rootElement,
  nodes: ast,
  enabled: () => !!props.suspendOnDeactivate,
  hostActive: displayActive,
  live: () => !!props.isStreaming || internalIsStreaming.value,
  held,
  layout: () => [
    props.styleOptions,
    props.toolDisplay,
    props.defaultCodeBlockExpanded,
    props.seamlessMode,
    props.defaultRenderHtml,
    props.shouldFreeze,
  ],
  state: viewState,
  layoutState,
});
onDeactivated(() => {
  localHostActive.value = false;
});
onActivated(() => {
  localHostActive.value = true;
});
watch(
  displayActive,
  (active) => {
    if (active) viewState.prune(ast.value);
  },
  { flush: "post" }
);

/**
 * 实际生效的动画启用状态
 */
const renderEnableAnimation = computed(() => {
  if (animationDisabledAfterStreaming.value || hasResumed.value) return false;
  return props.enableEnterAnimation;
});

const getStreamEffectStats = useStreamStardust(
  rootElement,
  () => props.streamEffect,
  () => displayActive.value && props.enableEnterAnimation,
  () => props.isStreaming || internalIsStreaming.value
);

// 提供上下文给子组件
provide(RICH_TEXT_CONTEXT_KEY, {
  streamEffect: computed(() => props.streamEffect),
  streamEffectActive: computed(
    () => displayActive.value && props.enableEnterAnimation
  ),
  images: imageList,
  enableEnterAnimation: renderEnableAnimation,
  defaultRenderHtml: computed(() => props.defaultRenderHtml),
  seamlessMode: computed(() => props.seamlessMode),
  defaultCodeBlockExpanded: computed(() => props.defaultCodeBlockExpanded),
  defaultToolCallCollapsed: computed(() => props.defaultToolCallCollapsed),
  toolDisplay: computed(() => props.toolDisplay),
  enableCdnLocalizer: computed(() => props.enableCdnLocalizer),
  allowExternalScripts: computed(() => props.allowExternalScripts),
  allowDangerousHtml: computed(() => props.allowDangerousHtml),
  resolveAsset: props.resolveAsset,
  renderFilePlaceholder: (assetId: string) =>
    props.renderFilePlaceholder?.(assetId) ?? null,
  shouldFreeze: computed(() => props.shouldFreeze),
  isStreaming: computed(() => props.isStreaming || internalIsStreaming.value),
  showTokenCount: computed(() => props.showTokenCount),
});

// 纯 markdown-it 渲染的 HTML
const htmlContent = ref("");

// 流式累积的原始文本缓冲
const buffer = ref("");

// 纯模式首次渲染时创建；默认 AST 模式仅持有自身处理器。
const artifactScope = inject(artifactScopeKey, undefined);
let pureMarkdown: MarkdownIt | null = null;
const renderPureMarkdown = (text: string): string => {
  if (!pureMarkdown) {
    pureMarkdown = new MarkdownIt({
      html: true,
      breaks: true,
      linkify: true,
      typographer: true,
    });
    if (props.resources) enableMessageFileLinks(pureMarkdown);
  }
  const html = prepareResourceHtml(pureMarkdown.render(text), props.resources);
  // Pure markdown-it bypasses the HTML node filters. Keep executable content
  // confined to the interactive viewer, including in this display mode.
  return artifactScope ? DOMPurify.sanitize(html, { FORBID_TAGS: ["style"] }) : html;
};

/**
 * 根据版本创建对应的处理器（仅 AST 模式下使用）
 */
const createProcessor = (version: RendererVersion) => {
  switch (version) {
    case RendererVersion.V2_CUSTOM_PARSER: {
      // 提取思考标签名集合传递给 V2 处理器
      const thinkTagNames = new Set(
        props.llmThinkRules?.map((rule) => rule.tagName) || []
      );
      return new StreamProcessorV2({
        onPatch: enqueuePatch,
        llmThinkTagNames: thinkTagNames,
        llmThinkRules: props.llmThinkRules || [],
        defaultToolCallCollapsed: props.defaultToolCallCollapsed,
        safetyGuardEnabled: props.safetyGuardEnabled,
        vcpFuzzyModeEnabled: props.vcpFuzzyModeEnabled,
      });
    }
    case RendererVersion.V1_MARKDOWN_IT:
    default:
      return new StreamProcessor({
        messageResources: !!props.resources,
        onPatch: enqueuePatch,
        defaultToolCallCollapsed: props.defaultToolCallCollapsed,
      });
  }
};

// 仅实例替换参与响应式；解析器内部 AST、索引和缓存保持原始对象。
const streamProcessor = shallowRef<ReturnType<typeof createProcessor> | null>(
  null
);

// 流式控制器实例（用于平滑化）
let streamController: StreamController | null = null;

let unsubscribe: (() => void) | null = null;
let unsubscribeComplete: (() => void) | null = null;

/**
 * 经过正则处理后的内容
 * 这是所有渲染逻辑的统一入口点
 */
const prepareContentForRender = (
  rawText: string,
  isStreaming: boolean | undefined,
  hideTrailingHtml = false
): string =>
  transformVcpTextOutsideBatches(rawText, (outside) => {
    let text = outside.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (props.regexRules && props.regexRules.length > 0) {
      text = applyRegexRules(text, props.regexRules, isStreaming);
    }
    if (hideTrailingHtml) text = hideTrailingIncompleteHtmlTag(text);
    text = wrapBareHtmlPage(text);
    if (props.resolveAsset && !useAstRenderer.value) {
      text = props.resolveAsset(text);
    }
    if (text && !text.endsWith("\n")) text += "\n";
    return text;
  });

const processedContent = computed(() =>
  prepareContentForRender(props.content || "", props.isStreaming)
);

const prepareStreamBufferForRender = (rawText: string): string =>
  prepareContentForRender(rawText, true, true);

/**
 * 静态内容模式：首次进入阅读区后初始化，已解析的内容继续跟随源码更新。
 */
let staticContentInitialized = false;
watch(
  () =>
    [
      displayActive.value || staticContentInitialized
        ? processedContent.value
        : null,
      props.streamSource,
    ] as const,
  ([newContent, source]) => {
    if (newContent === null || source) return;
    if (!displayActive.value) viewState.clear();
    staticContentInitialized = true;

    // The final snapshot includes the smoothing tail; detach before replacing its buffer.
    unsubscribe?.();
    unsubscribe = null;
    unsubscribeComplete?.();
    unsubscribeComplete = null;
    streamController?.stop();
    streamController = null;
    internalIsStreaming.value = false;

    if (typeof newContent !== "string" || !newContent) {
      // 清空
      buffer.value = "";
      htmlContent.value = "";
      streamProcessor.value?.reset?.();
      return;
    }

    buffer.value = newContent;

    if (useAstRenderer.value) {
      if (!streamProcessor.value) {
        streamProcessor.value = createProcessor(props.version);
      }
      if (
        !props.isStreaming &&
        typeof streamProcessor.value.setStaticContent === "function"
      ) {
        // 非流式状态下，使用优化的静态内容设置接口，避免重复解析
        streamProcessor.value.setStaticContent(newContent);
      } else {
        streamProcessor.value.setContent(newContent).then(() => {
          // 只有在非流式状态下才 finalize（finalize 会强制结束思考状态）
          if (!props.isStreaming) {
            streamProcessor.value?.finalize();
          }
        });
      }
    } else {
      // 纯 markdown-it：直接全量渲染
      htmlContent.value = renderPureMarkdown(newContent);
    }
  },
  { immediate: true }
);

/**
 * 监听会影响 AST 结构或处理器行为的配置变化
 */
watch(
  () =>
    [
      props.version,
      props.llmThinkRules,
      props.defaultToolCallCollapsed,
      props.safetyGuardEnabled,
      props.vcpFuzzyModeEnabled,
    ] as const,
  ([newVersion]) => {
    if (useAstRenderer.value) pureMarkdown = null;
    if (!displayActive.value) viewState.clear();
    if (!staticContentInitialized && !displayActive.value) return;
    // 流式模式或无静态内容时，交给流式逻辑处理
    if (!props.content || props.streamSource) {
      if (!useAstRenderer.value) {
        // 切到纯模式时清理 AST 处理器
        streamProcessor.value = null;
      }
      return;
    }

    // 静态内容 + 处理器配置切换：继续使用统一预处理后的内容，
    // 避免配置变更后丢失正则、换行规范化或裸 HTML 包裹结果。
    const content = processedContent.value;
    buffer.value = content;

    if (useAstRenderer.value) {
      // AST 模式
      const processor = createProcessor(newVersion);
      streamProcessor.value = processor;
      if (typeof processor.setStaticContent === "function") {
        processor.setStaticContent(content);
      } else {
        processor.setContent(content).then(() => {
          processor.finalize();
        });
      }
    } else {
      // 纯渲染模式
      streamProcessor.value = null;
      htmlContent.value = renderPureMarkdown(content);
    }
  },
  { deep: true }
);

/**
 * 监听流式状态变化
 * 当流式结束时，确保执行 finalize 以清理状态（如强制结束思考）
 * 同时永久禁用动画，防止总刷新及后续更新触发动画重播
 */
watch(
  () => props.isStreaming,
  (newIsStreaming) => {
    if (newIsStreaming) {
      hasResumed.value = false;
      // 重新开始流式传输，启用动画
      animationDisabledAfterStreaming.value = false;
    } else if (useAstRenderer.value && streamProcessor.value) {
      // 流式结束，永久禁用动画，直到下一次流式开始
      animationDisabledAfterStreaming.value = true;
      streamProcessor.value.finalize();
    }
  }
);

/**
 * 流式模式：组件挂载时订阅 streamSource
 */
onMounted(() => {
  if (!props.streamSource) return;

  if (props.verboseLogging) {
    console.log(
      `%c[RichTextRenderer] Streaming Started%c\nVersion: ${props.version}\nSmoothing: ${props.smoothingEnabled}\nThrottle: ${props.throttleEnabled} (${props.throttleMs}ms)`,
      "color: #409EFF; font-weight: bold; font-size: 12px;",
      "color: inherit;"
    );
  }

  // 初始化状态
  buffer.value = "";
  htmlContent.value = "";

  if (useAstRenderer.value) {
    streamProcessor.value = createProcessor(props.version);
    streamProcessor.value.reset();
  } else {
    streamProcessor.value = null;
  }

  // 订阅流式数据
  internalIsStreaming.value = true;
  animationDisabledAfterStreaming.value = false; // 开始流式，启用动画

  // 判断是否启用平滑化（仅在 AST 模式下且明确启用时使用）
  const useSmoothing = props.smoothingEnabled !== false && useAstRenderer.value;

  if (useSmoothing) {
    // 创建流控制器（用于平滑化）
    streamController = new StreamController({
      onContent: (smoothedContent: string) => {
        if (props.verboseLogging) {
          const displayStr =
            smoothedContent.length > 20
              ? smoothedContent.slice(0, 20) + "..."
              : smoothedContent;
          console.log(
            `%c[RichTextRenderer] Smooth Emit: "${displayStr.replace(/\n/g, "\\n")}" (len: ${smoothedContent.length})`,
            "color: #67C23A;"
          );
        }

        // 接收平滑化后的增量内容，累积到 buffer
        buffer.value += smoothedContent;

        const bufferToProcess = prepareStreamBufferForRender(buffer.value);

        if (useAstRenderer.value) {
          if (props.verboseLogging) {
            console.debug(
              `[RichTextRenderer] Triggering Parse (total len: ${bufferToProcess.length})`
            );
          }
          streamProcessor.value?.setContent(bufferToProcess);
        } else {
          htmlContent.value = renderPureMarkdown(bufferToProcess);
        }
      },
      smoothingEnabled: true,
      verboseLogging: props.verboseLogging,
      baseCharsPerFrame: 2,
      accelerationThreshold: 200,
      emergencyFlushThreshold: 1000,
    });

    // 标记已挂载，启动控制器
    streamController.markMounted();
    streamController.start();

    // 订阅原始数据，推入控制器
    unsubscribe = props.streamSource.subscribe((chunk) => {
      if (props.verboseLogging) {
        console.debug(
          `[RichTextRenderer] Raw Chunk received: ${chunk.length} chars`
        );
      }
      streamController?.push(chunk);
    });
  } else {
    // 不使用平滑化，直接处理
    unsubscribe = props.streamSource.subscribe((chunk) => {
      buffer.value += chunk;

      const bufferToProcess = prepareStreamBufferForRender(buffer.value);

      if (useAstRenderer.value) {
        // 对于流式数据，每次都处理整个应用了正则的缓冲区
        // StreamProcessor 的 diff 机制和 useMarkdownAst 的节流会处理性能问题
        streamProcessor.value?.setContent(bufferToProcess);
      } else {
        // 纯 markdown-it：每次全量重渲染
        htmlContent.value = renderPureMarkdown(bufferToProcess);
      }
    });
  }

  // 监听流完成事件
  if (props.streamSource.onComplete) {
    unsubscribeComplete = props.streamSource.onComplete(() => {
      internalIsStreaming.value = false;

      // 流式结束，永久禁用动画，防止总刷新触发动画重播
      animationDisabledAfterStreaming.value = true;

      // 如果使用了平滑化，先冲刷剩余数据
      if (streamController) {
        streamController.flushAndStop();
        streamController = null;
      }

      if (useAstRenderer.value) {
        streamProcessor.value?.finalize();
      }
    });
  }
});

onBeforeUnmount(() => {
  unsubscribe?.();
  unsubscribe = null;
  unsubscribeComplete?.();
  unsubscribeComplete = null;
  // 停止 rAF 循环，防止卸载后继续触发 onContent 回调导致内存泄漏
  streamController?.stop();
  streamController = null;
  // 销毁处理器，防止卸载后的异步操作继续更新 AST
  if (streamProcessor.value) {
    if (
      "destroy" in streamProcessor.value &&
      typeof streamProcessor.value.destroy === "function"
    ) {
      streamProcessor.value.destroy();
    } else {
      streamProcessor.value.reset?.();
    }
    streamProcessor.value = null;
  }

  // 主动释放大对象引用，降低长会话切换/卸载后的 WebView2 常驻内存压力
  disposeMarkdownAst();
  imageIndex.clear();
  pureMarkdown = null;
  imageList.value = [];
  buffer.value = "";
  htmlContent.value = "";
});

// 暴露 AST 给父组件（用于测试和调试）
defineExpose({
  ast,
  ...(import.meta.env.DEV ? { getStreamEffectStats } : {}),
});
</script>

<style scoped>
.rich-text-renderer {
  /* 生成内容的常见主题别名，限定在渲染器内并随应用主题继承。 */
  --primary-text: var(--text-color);
  --text-primary: var(--text-color);
  --text-color-primary: var(--text-color);
  --color-text: var(--text-color);
  --secondary-text: var(--text-color-light);
  --text-secondary: var(--text-color-light);
  --text-color-secondary: var(--text-color-light);
  --text-muted: var(--text-color-light);
  --muted-text: var(--text-color-light);

  --primary-bg: var(--bg-color);
  --bg-primary: var(--bg-color);
  --background-color: var(--bg-color);
  --secondary-bg: var(--container-bg);
  --bg-secondary: var(--container-bg);
  --surface-color: var(--container-bg);
  --tertiary-bg: var(--card-bg);
  --bg-tertiary: var(--card-bg);

  --color-border: var(--border-color);
  --border-light: var(--border-color-light);
  --accent-color: var(--primary-color);
  --color-primary: var(--primary-color);
  --color-success: var(--success-color);
  --color-warning: var(--warning-color);
  --color-danger: var(--danger-color);
  --color-error: var(--error-color);
  --color-info: var(--info-color);

  font-size: 14px;
  line-height: 1.6;
  color: var(--text-color);
}

/* Keep descendant margins inside the measured box across display-tree disposal. */
.rich-text-recyclable {
  display: flow-root;
}

/* 图片基础样式：仅设置不影响尺寸的属性，避免覆盖自带样式 */
.rich-text-renderer :deep(img[data-message-resource]) {
  cursor: zoom-in;
}
.rich-text-renderer :deep(a[href] img[data-message-resource]) {
  cursor: pointer;
}
.rich-text-renderer :deep(img) {
  border-radius: 4px;
  margin: 4px 0;
  vertical-align: middle;
}

/* Markdown images limit their wrapper so the toolbar stays next to the image. */
.rich-text-renderer
  :deep(img:where(:not([width], [data-explicit-image-width], .markdown-image))) {
  max-width: min(100%, var(--rich-text-image-max-width, 100%));
}

.rich-text-renderer
  :deep(
    img:where(:not([width], [height], [data-explicit-image-width], [style*="height" i]))
  ) {
  max-height: 720px;
  height: auto;
}

/* 块级节点渲染优化：出视口不渲染 */
/* :deep(.rich-text-block:not(.no-cv)) { */
/*
    使用 content-visibility: auto 让浏览器跳过不在视口内的节点渲染。
    这能极大提升长消息列表的滚动性能。
    但是会导致跳动
  */
/* content-visibility: auto; */
/*
    配合 contain-intrinsic-size 防止滚动条因高度塌陷而跳动。
    这里给一个通用的预估高度。
  */
/* contain-intrinsic-size: auto 40px; */
/* } */

/* 节点进入动画：淡入+轻微下移 */
:deep(.rich-text-node) {
  animation: fade-in-up 0.3s ease-out forwards;
  opacity: 0;
}

@keyframes fade-in-up {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
</style>
