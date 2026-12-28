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
  <details
    :class="[
      attributes.class,
      !nativeLayout && [
        'details-node',
        `variant-${variant}`,
        `tone-${tone}`,
        { 'is-dense': isDense },
      ],
    ]"
    :title="attributes.title"
    :aria-label="attributes['aria-label']"
    :open="isOpen"
    :data-node-id="nodeId"
    :style="sanitizedStyle"
    @toggle="handleToggle"
  >
    <summary
      v-if="nativeLayout"
      :class="summaryAttrs.class"
      :style="summaryAttrs.style && sanitizeInlineStyle(summaryAttrs.style)"
      :title="summaryAttrs.title"
      :aria-label="summaryAttrs['aria-label']"
    >
      <AstNodeRenderer
        v-if="summaryNodes.length"
        :nodes="summaryNodes"
        :disclosure-path="`${disclosurePath}/summary`"
        :enable-enter-animation="false"
      />
      <template v-else-if="!summaryNode">{{ fallbackSummary }}</template>
    </summary>
    <summary v-else class="details-summary">
      <span class="details-arrow" :class="{ 'is-expanded': isOpen }">
        <ChevronRight :size="16" />
      </span>

      <div class="details-title">
        <AstNodeRenderer
          v-if="summaryNodes.length > 0"
          :nodes="summaryNodes"
          :disclosure-path="`${disclosurePath}/summary`"
          :enable-enter-animation="false"
        />
        <span v-else class="details-fallback-title">{{ fallbackSummary }}</span>
      </div>

      <div class="details-actions" v-if="showCopyButton">
        <el-tooltip :content="copied ? '已复制' : '复制内容'" :show-after="300">
          <button
            class="details-action-btn"
            :class="{ 'is-active': copied }"
            @click.stop.prevent="handleCopy"
            aria-label="复制内容"
          >
            <Check v-if="copied" :size="14" />
            <Copy v-else :size="14" />
          </button>
        </el-tooltip>
      </div>
    </summary>

    <AstNodeRenderer
      v-if="nativeLayout && bodyInitialized && bodyNodes.length"
      :nodes="bodyNodes"
      :disclosure-path="`${disclosurePath}/body`"
    />
    <div
      v-else-if="!nativeLayout"
      ref="contentRef"
      class="details-content"
      :class="{ 'has-max-height': !!maxHeightStyle }"
      :style="maxHeightStyle ? { maxHeight: maxHeightStyle } : undefined"
    >
      <AstNodeRenderer
        v-if="bodyInitialized && bodyNodes.length > 0"
        :nodes="bodyNodes"
        :disclosure-path="`${disclosurePath}/body`"
      />
    </div>
  </details>
</template>

<script setup lang="ts">
import { getBrowserClipboard } from "@/platform/browser";

import {
  useRendererNodeState,
  rendererDetailsCopyKey,
} from "../../composables/useRendererViewState";
import {
  computed,
  inject,
  nextTick,
  onBeforeUnmount,
  provide,
  ref,
  watch,
} from "vue";
import { ChevronRight, Copy, Check } from "lucide-vue-next";
import type { AstNode, GenericHtmlNode } from "../../../../shared/rich-text/types";
import AstNodeRenderer from "../AstNodeRenderer";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createModuleLogger } from "@/utils/logger";
import { customMessage } from "@/utils/customMessage";

const errorHandler = createModuleErrorHandler("rich-text-renderer/DetailsNode");
const logger = createModuleLogger("rich-text-renderer/DetailsNode");

const props = defineProps<{
  nodeId: string;
  disclosurePath?: string;
  tagName: string;
  attributes: Record<string, string>;
  /** 原始 AST 子节点数组（由 AstNodeRenderer 通过 sourceNodes 模式传入） */
  sourceNodes?: AstNode[];
}>();

// ============ 工具函数 ============

/**
 * 解析 HTML 风格的布尔属性
 * - 缺失（undefined） → false
 * - 存在且值不为 "false" / "0" → true
 */
function parseBooleanAttr(val: string | undefined): boolean {
  if (val === undefined || val === null) return false;
  if (val === "false" || val === "0") return false;
  return true;
}

/**
 * 把 max-height 输入规范化：纯数字补 px，其余原样
 */
function formatMaxHeight(val: string | undefined): string | undefined {
  if (!val) return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  if (/^\d+(\.\d+)?$/.test(trimmed)) return `${trimmed}px`;
  return trimmed;
}

/**
 * 内联 style 安全清理（复用自 GenericHtmlNode 的同名逻辑）
 * 过滤可能导致布局逃逸或覆盖宿主 UI 的 CSS 属性
 */
const DANGEROUS_STYLE_PATTERNS = [
  /position\s*:\s*(fixed|sticky)/gi,
  /z-index\s*:\s*\d{4,}/gi,
];

function sanitizeInlineStyle(styleStr: string): string {
  if (!styleStr || typeof styleStr !== "string") return "";
  let sanitized = styleStr;
  for (const pattern of DANGEROUS_STYLE_PATTERNS) {
    pattern.lastIndex = 0;
    sanitized = sanitized.replace(pattern, "/* blocked */");
  }
  return sanitized;
}

// ============ 属性解析 ============

const VALID_VARIANTS = new Set(["default", "card", "ghost"]);
const VALID_TONES = new Set([
  "neutral",
  "info",
  "success",
  "warning",
  "danger",
]);

const variant = computed<"default" | "card" | "ghost">(() => {
  const v = props.attributes["data-variant"];
  if (v && VALID_VARIANTS.has(v)) return v as "default" | "card" | "ghost";
  return "default";
});

const tone = computed<"neutral" | "info" | "success" | "warning" | "danger">(
  () => {
    const t = props.attributes["data-tone"];
    if (t && VALID_TONES.has(t))
      return t as "neutral" | "info" | "success" | "warning" | "danger";
    return "neutral";
  }
);

const maxHeightStyle = computed(() =>
  formatMaxHeight(props.attributes["data-max-height"])
);

const isDense = computed(() =>
  parseBooleanAttr(props.attributes["data-dense"])
);

const showCopyButton = computed(
  () => !parseBooleanAttr(props.attributes["data-no-copy"])
);

const fallbackSummary = computed(
  () => props.attributes["data-summary"] || "详情"
);

const sanitizedStyle = computed(() => {
  const raw = props.attributes.style;
  if (!raw) return undefined;
  return sanitizeInlineStyle(raw);
});

// ============ summary / body 拆分 ============

const summaryNode = computed(() =>
  props.sourceNodes?.find(
    (node): node is GenericHtmlNode =>
      node.type === "generic_html" &&
      node.props.tagName.toLowerCase() === "summary"
  )
);
const summaryAttrs = computed<Record<string, string>>(
  () => summaryNode.value?.props.attributes ?? {}
);
const summaryNodes = computed(() => summaryNode.value?.children ?? []);
const bodyNodes = computed(() =>
  (props.sourceNodes ?? []).filter((node) => node !== summaryNode.value)
);

// Keep authored child selectors intact. Explicit AIO panel controls take priority.
const nativeLayout = computed(() => {
  const attrs = props.attributes;
  if (attrs["data-variant"] === "native") return true;
  if (
    VALID_VARIANTS.has(attrs["data-variant"]) ||
    VALID_TONES.has(attrs["data-tone"]) ||
    isDense.value ||
    maxHeightStyle.value
  ) {
    return false;
  }
  return [attrs, summaryAttrs.value].some(
    (part) => part.class?.trim() || part.style?.trim()
  );
});

// ============ 展开/折叠状态 ============

/**
 * 是否默认展开
 * - HTML 原生 `open` 属性存在 → 展开
 * - 否则 → 折叠（与 HTML 标准一致）
 */
const viewState = useRendererNodeState(() => props.nodeId, "details");
const isOpen = viewState.ref("isOpen", parseBooleanAttr(props.attributes.open));
// Keep visited bodies alive when collapsed so forms, editors and nested choices survive.
const bodyInitialized = viewState.ref("bodyInitialized", false);
const copiedBody = viewState.ref("copiedBody", false);
const inheritedCopy = inject(rendererDetailsCopyKey, undefined);
const copyBody = computed(() => copiedBody.value || !!inheritedCopy?.value);
provide(rendererDetailsCopyKey, copyBody);
watch(
  [isOpen, copyBody],
  ([open, copying]) => {
    if (open || copying) bodyInitialized.value = true;
  },
  { immediate: true, flush: "sync" }
);

function handleToggle(event: Event) {
  const target = event.target as HTMLDetailsElement | null;
  if (target) {
    isOpen.value = target.open;
  }
}

// ============ 复制按钮 ============

const contentRef = ref<HTMLElement | null>(null);
const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | null = null;

async function handleCopy() {
  // Read the same rendered text as before, including unopened nested details.
  copiedBody.value = true;
  await nextTick();
  const el = contentRef.value;
  if (!el) {
    logger.warn("复制失败：内容容器引用为空");
    return;
  }

  // Restoring content-visibility:auto on a visible body can replace its real
  // height with the intrinsic placeholder for one frame and clamp scrollTop.
  // Check a child: the container itself still has a box when its body is skipped.
  const disclosures = [el.closest("details"), ...el.querySelectorAll("details")]
    .filter((node): node is HTMLDetailsElement => !!node && !node.open);
  const visibility = [el, ...el.querySelectorAll<HTMLElement>(".details-content")]
    .filter(
      (node) =>
        !node.firstElementChild?.checkVisibility?.({ contentVisibilityAuto: true })
    )
    .map((node) => ({
      node,
      value: node.style.getPropertyValue("content-visibility"),
      priority: node.style.getPropertyPriority("content-visibility"),
    }));
  let text: string;
  try {
    for (const node of disclosures) node.open = true;
    for (const { node } of visibility)
      node.style.setProperty("content-visibility", "visible", "important");
    text = el.innerText?.trim() ?? "";
  } finally {
    for (const node of disclosures) node.open = false;
    for (const { node, value, priority } of visibility) {
      if (value) node.style.setProperty("content-visibility", value, priority);
      else node.style.removeProperty("content-visibility");
    }
  }
  if (!text) {
    customMessage.warning("内容为空");
    return;
  }

  const ok = await errorHandler.wrapAsync(
    async () => {
      await getBrowserClipboard().writeText(text);
      return true;
    },
    { userMessage: "复制失败，请检查剪贴板权限" }
  );

  if (ok === null) return;

  copied.value = true;
  customMessage.success("已复制");
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    copied.value = false;
    copyTimer = null;
  }, 1500);
}
onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer);
});
</script>

<style scoped>
/* ============ 容器基础 ============ */

.details-node {
  display: block;
  margin: 12px 0;
  border-radius: 8px;
  box-sizing: border-box;
  overflow: hidden;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease;
  /* tone 强调色变量，由子选择器覆盖 */
  --details-accent: var(--el-color-info, #909399);
  --details-accent-rgb: var(--el-color-info-rgb, 144, 147, 153);
}

/* ============ Variant: default ============ */

.details-node.variant-default {
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
}

.details-node.variant-default[open] {
  border-color: var(--details-accent);
}

/* ============ Variant: card ============ */

.details-node.variant-card {
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  box-shadow: var(--el-box-shadow-light, 0 2px 8px rgba(0, 0, 0, 0.08));
}

.details-node.variant-card .details-summary {
  background-color: rgba(
    var(--details-accent-rgb),
    calc(var(--card-opacity, 1) * 0.08)
  );
}

.details-node.variant-card[open] .details-summary {
  background-color: rgba(
    var(--details-accent-rgb),
    calc(var(--card-opacity, 1) * 0.12)
  );
  border-bottom: var(--border-width) solid var(--border-color);
}

/* ============ Variant: ghost ============ */

.details-node.variant-ghost {
  background-color: transparent;
  border: none;

  border-radius: 0;
  padding-left: 4px;
}

.details-node.variant-ghost .details-summary {
  padding: 6px 8px;
}

/* ============ Tone 强调色 ============ */

.details-node.tone-neutral {
  --details-accent: var(--el-color-info, #909399);
  --details-accent-rgb: var(--el-color-info-rgb, 144, 147, 153);
}

.details-node.tone-info {
  --details-accent: var(--el-color-primary, #409eff);
  --details-accent-rgb: var(--el-color-primary-rgb, 64, 158, 255);
}

.details-node.tone-success {
  --details-accent: var(--el-color-success, #67c23a);
  --details-accent-rgb: var(--el-color-success-rgb, 103, 194, 58);
}

.details-node.tone-warning {
  --details-accent: var(--el-color-warning, #e6a23c);
  --details-accent-rgb: var(--el-color-warning-rgb, 230, 162, 60);
}

.details-node.tone-danger {
  --details-accent: var(--el-color-danger, #f56c6c);
  --details-accent-rgb: var(--el-color-danger-rgb, 245, 108, 108);
}

/* ============ 标题栏 ============ */

.details-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  cursor: pointer;
  user-select: none;
  list-style: none;
  outline: none;
  transition: background-color 0.2s ease;
}

/* 隐藏浏览器默认的三角箭头 */
.details-summary::-webkit-details-marker {
  display: none;
}

.details-summary::marker {
  content: "";
}

.details-summary:hover {
  background-color: rgba(
    var(--details-accent-rgb),
    calc(var(--card-opacity, 1) * 0.06)
  );
}

.details-summary:focus-visible {
  outline: 2px solid var(--details-accent);
  outline-offset: -2px;
}

/* dense 紧凑模式 */
.details-node.is-dense .details-summary {
  padding: 6px 10px;
}

/* 箭头 */
.details-arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  color: var(--details-accent);
  transition: transform 0.2s ease;
}

.details-arrow.is-expanded {
  transform: rotate(90deg);
}

/* 标题 */
.details-title {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  font-weight: 600;
  color: var(--el-text-color-primary, #303133);
  line-height: 1.4;
  word-break: break-word;
}

/* 标题内被 AstNodeRenderer 递归出来的 paragraph 等块级元素需要去掉默认 margin */
.details-title :deep(p),
.details-title :deep(.rich-text-block) {
  margin: 0;
  display: inline;
}

.details-fallback-title {
  color: var(--el-text-color-secondary, #909399);
  font-weight: 500;
}

/* 操作按钮区 */
.details-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.details-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  background: transparent;
  border: none;
  border-radius: 4px;
  color: var(--el-text-color-secondary, #909399);
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.details-action-btn:hover {
  background-color: rgba(
    var(--details-accent-rgb),
    calc(var(--card-opacity, 1) * 0.15)
  );
  color: var(--details-accent);
}

.details-action-btn.is-active {
  color: var(--el-color-success, #67c23a);
}

/* ============ 内容区 ============ */

.details-content {
  padding: 12px 14px;
  color: var(--el-text-color-regular, #606266);
  /* content-visibility 让 viewport 外的内容跳过渲染 */
  content-visibility: auto;
  contain-intrinsic-size: 0 auto 200px;
}

.details-node.is-dense .details-content {
  padding: 8px 10px;
}

/* 当设置了 max-height 时启用纵向滚动 */
.details-content.has-max-height {
  overflow-y: auto;
  overflow-x: hidden;
}

/* 内容区第一个块级子元素去掉顶部 margin */
.details-content > :deep(*:first-child) {
  margin-top: 0;
}

.details-content > :deep(*:last-child) {
  margin-bottom: 0;
}

/* ghost variant 内容区也降低 padding */
.details-node.variant-ghost .details-content {
  margin-inline-start: 14px;
  padding: 8px 8px 8px 12px;
  border-inline-start: 1px solid
    color-mix(in srgb, var(--details-accent) 35%, var(--border-color));
}
</style>
