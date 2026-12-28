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
    :id="containerId"
    class="markdown-html-block"
    v-resource-media="resources"
    v-html="processedContent"
  ></div>
</template>

<script setup lang="ts">
import { useAgentAssetContext } from "@/tools/agent-manager/composables/useAgentAssetContext";
import { computed, inject, type ComputedRef } from "vue";
import DOMPurify from "dompurify";
import { artifactScopeKey } from "../../composables/artifactScope";
import { processMessageAssetsSync } from "@/tools/agent-manager/utils/agentAssetUtils";
import { hasAssetReference } from "@/shared/agents/asset-refs";
import type { ChatAgent } from "@/shared/agents/types";
import { processHtmlStyles, generateSimpleId } from "../../utils/cssUtils";
import {
  messageResourcesKey,
  prepareResourceHtml,
  vResourceMedia,
} from "../../utils/messageResources";

const resources = inject(messageResourcesKey, undefined);
const artifactScope = inject(artifactScopeKey, undefined);

const props = defineProps<{
  nodeId: string;
  content: string;
  /** 外部传入的 ID，用于样式隔离对齐 */
  id?: string;
}>();

// 优先使用外部传入的 ID，否则生成唯一 ID 用于样式隔离
const containerId = props.id || generateSimpleId("html-block");

// 注入当前 Agent（由 MessageContent 提供，用于解析 agent-asset:// URL）
const { libraries: assetLibraries } = useAgentAssetContext();
const assetBindings = inject<ComputedRef<
  import("@/shared/agents/asset-bindings").AgentAssetBindings | undefined
> | null>("messageAssetBindings", null);
const currentAgent = inject<ComputedRef<ChatAgent | undefined> | null>(
  "currentAgent",
  null
);

// 净化 HTML 内容以防止 XSS 攻击
// 块级 HTML 允许更多标签，但仍然严格过滤危险内容
// 性能优化：添加内容长度限制，避免处理超大 HTML 导致卡顿
const sanitizedContent = computed(() => {
  const MAX_HTML_LENGTH = 1000 * 1000 * 10; // 最大 10MB HTML

  if (props.content.length > MAX_HTML_LENGTH) {
    console.warn(
      `[HtmlBlockNode] HTML content too large (${props.content.length} chars), truncating to ${MAX_HTML_LENGTH}`
    );
    return (
      `<div style="color: var(--el-color-warning); padding: 12px; border: 1px solid var(--el-color-warning); border-radius: 4px;">
      ⚠️ HTML 内容过大 (${(props.content.length / 1024).toFixed(1)}KB)，已截断显示前 ${(MAX_HTML_LENGTH / 1024).toFixed(1)}KB 以保护性能。
    </div>` +
      DOMPurify.sanitize(props.content.slice(0, MAX_HTML_LENGTH), {
        ALLOWED_TAGS: [
          "div",
          "p",
          "span",
          "b",
          "i",
          "u",
          "em",
          "strong",
          "br",
          "hr",
        ],
        ALLOWED_ATTR: ["class", "style"],
      })
    );
  }

  const config = {
    ALLOWED_TAGS: [
      // 结构与语义
      "div",
      "p",
      "section",
      "article",
      "aside",
      "header",
      "footer",
      "nav",
      "main",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "blockquote",
      "figure",
      "figcaption",
      // 文本格式
      "span",
      "b",
      "i",
      "u",
      "s",
      "em",
      "strong",
      "code",
      "pre",
      "br",
      "hr",
      "mark",
      "small",
      "del",
      "ins",
      "sub",
      "sup",
      "abbr",
      "kbd",
      "q",
      "cite",
      "time",
      // 链接与媒体
      "a",
      "img",
      "audio",
      "video",
      "source",
      "iframe",
      // 列表
      "ul",
      "ol",
      "li",
      "dl",
      "dt",
      "dd",
      // 表格
      "table",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "th",
      "td",
      "caption",
      "colgroup",
      "col",
      // 表单
      "form",
      "fieldset",
      "legend",
      "label",
      "input",
      "button",
      "select",
      "option",
      "textarea",
      // 交互式
      "details",
      "summary",
      // 仪表与进度
      "progress",
      "meter",
      // 样式
      "style",
      // 用于测试的自定义 XML
      "user",
      "name",
      "age",
      "email",
      "config",
      "setting",
    ],
    // 允许所有 SVG 相关的标签和属性
    ADD_TAGS: [
      "svg",
      "path",
      "circle",
      "rect",
      "line",
      "polyline",
      "polygon",
      "ellipse",
      "g",
      "defs",
      "symbol",
      "use",
      "animate",
      "animateTransform",
      "animateMotion",
      "mpath",
      "set",
    ],
    ADD_ATTR: [
      "d",
      "viewBox",
      "fill",
      "stroke",
      "stroke-width",
      "cx",
      "cy",
      "r",
      "x",
      "y",
      "width",
      "height",
      "points",
      "transform",
      "opacity",
      "xlink:href",
    ],
    ALLOWED_ATTR: [
      // 通用
      "class",
      "id",
      "style",
      "title",
      "lang",
      "dir",
      // Links
      "href",
      "target",
      "rel",
      "download",
      // Media
      "src",
      "alt",
      "width",
      "height",
      "poster",
      "preload",
      "controls",
      "autoplay",
      "loop",
      "muted",
      // iframe - 谨慎使用
      "allowfullscreen",
      "frameborder",
      // Tables
      "colspan",
      "rowspan",
      "scope",
      "align",
      "valign",
      // Forms
      "type",
      "name",
      "value",
      "placeholder",
      "disabled",
      "checked",
      "selected",
      "readonly",
      "action",
      "method",
      "for",
      "min",
      "max",
      "step",
      "rows",
      "cols",
      // Interactive
      "open",
      // Meter & Progress
      "low",
      "high",
      "optimum",
      // 其他
      "datetime",
      "cite",
      "loading",
      "decoding",
      "role",
      "aria-label",
      "aria-pressed",
    ],
    ALLOW_DATA_ATTR: true,
    FORBID_TAGS: [
      ...(artifactScope ? ["iframe"] : []),
      "script",
      "object",
      "embed",
      "applet",
      "link",
      "meta",
      "base",
    ],
    FORBID_ATTR: [
      "onerror",
      "onload",
      "onmouseover",
      "onmouseout",
      "onfocus",
      "onblur",
    ],
    // 强制 body 模式有助于保留 style 标签
    FORCE_BODY: true,
  };

  // 先解析资产，再统一净化最终 HTML，保留缺失占位并过滤原内容中的危险标签与属性。
  const prepared = prepareResourceHtml(props.content, resources);
  const content = hasAssetReference(prepared)
    ? processMessageAssetsSync(
        prepared,
        currentAgent?.value,
        assetBindings?.value,
        assetLibraries.value
      )
    : prepared;
  return DOMPurify.sanitize(content, config);
});

// 净化后的 HTML 应用样式隔离
const processedContent = computed(() => {
  let content = sanitizedContent.value;

  // 1. 处理样式隔离
  if (content.includes("<style")) {
    content = processHtmlStyles(content, containerId);
  }

  return content;
});
</script>

<style scoped>
.markdown-html-block {
  display: block;
  margin: 0.5em 0;
}
</style>
