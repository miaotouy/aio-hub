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
  <!-- 如果是 SVG 标签，不使用 div 包装，直接渲染组件以保持 SVG 结构合法性 -->
  <component
    v-if="isSvgTag"
    :is="safeTagName"
    v-bind="filteredAttributes"
    :class="computedClass"
    :data-node-id="nodeId"
  >
    <slot />
  </component>

  <span
    v-else-if="missingImageHtml"
    class="generic-node-wrapper is-transparent"
    :data-node-id="nodeId"
    v-html="missingImageHtml"
  ></span>

  <div
    v-else
    class="generic-node-wrapper"
    :class="{
      'has-hidden-audio': isHiddenAudio,
      'is-transparent': !isHiddenAudio,
    }"
  >
    <component
      :is="safeTagName"
      v-bind="filteredAttributes"
      :class="computedClass"
      :data-node-id="nodeId"
      v-resource-media.single="resources"
      :ref="setAudioRef"
    >
      <slot />
    </component>

    <!-- 针对隐形音频的兜底控制器 -->
    <div v-if="isHiddenAudio" class="audio-fallback-ctrl">
      <div class="ctrl-main">
        <div class="ctrl-info">
          <Volume2 :size="14" class="icon-v" />
          <span class="label">{{ audioDisplayName }}</span>
        </div>
        <div class="ctrl-btns">
          <el-button
            @click="togglePlay"
            circle
            size="small"
            :title="isPlaying ? '暂停' : '播放'"
          >
            <component :is="isPlaying ? Pause : Play" :size="12" />
          </el-button>
          <el-button @click="stopAudio" circle size="small" title="停止">
            <Square :size="12" />
          </el-button>
        </div>
        <div class="ctrl-status">
          <span v-if="isPlaying" class="playing-tag">正在播放</span>
          <span v-else class="paused-tag">已暂停</span>
        </div>
      </div>

      <div class="ctrl-progress">
        <el-slider
          v-model="currentTime"
          :max="duration"
          :step="0.1"
          :show-tooltip="false"
          size="small"
          @input="handleSeek"
          class="audio-slider"
        />
        <div class="time-display">
          <span>{{ formatTime(currentTime) }}</span>
          <span class="separator">/</span>
          <span>{{ formatTime(duration) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  computed,
  inject,
  ref,
  onMounted,
  onBeforeUnmount,
  watch,
  type ComponentPublicInstance,
} from "vue";
import {
  RICH_TEXT_CONTEXT_KEY,
  type RichTextContext,
} from "../../../../shared/rich-text/types";
import { Play, Pause, Square, Volume2 } from "lucide-vue-next";
import { artifactScopeKey } from "../../composables/artifactScope";
import {
  messageResourcesKey,
  isResourceMedia,
  isResourceLink,
  vResourceMedia,
} from "../../utils/messageResources";
import { resolveLocalPath } from "../../utils/path-utils";
import { createMissingImagePlaceholder } from "@/tools/agent-manager/utils/agentAssetUtils";

const props = defineProps<{
  nodeId: string;
  tagName: string;
  attributes: Record<string, string>;
  /** 显式传递 ID 属性 */
  id?: string;
  /** 是否允许渲染危险的 HTML 标签（覆盖 context 中的设置） */
  allowDangerousHtml?: boolean;
}>();

// 注入上下文以获取资产解析钩子
const resources = inject(messageResourcesKey, undefined);
const artifactScope = inject(artifactScopeKey, undefined);
const context = inject<RichTextContext | null>(RICH_TEXT_CONTEXT_KEY, null);

// 注入聊天设置 (由 MessageContent 提供)
const chatSettings = inject<any>("chatSettings", null);
// 注入当前 Agent (由 MessageContent 提供)
const currentAgent = inject<any>("currentAgent", null);

const audioRef = ref<HTMLAudioElement | null>(null);
const setAudioRef = (el: Element | ComponentPublicInstance | null) => {
  audioRef.value = isAudio.value && el instanceof HTMLAudioElement ? el : null;
};
const isPlaying = ref(false);
const isMuted = ref(false);
const currentTime = ref(0);
const duration = ref(0);

let cleanupAudioListeners: (() => void) | null = null;

// 音频显示名称
const audioDisplayName = computed(() => {
  const attrs = props.attributes;
  // 优先级：title > aria-label > alt > src 文件名 > 默认
  const title = attrs.title;
  if (title && typeof title === "string") return title;

  const ariaLabel = attrs["aria-label"];
  if (ariaLabel && typeof ariaLabel === "string") return ariaLabel;

  const alt = attrs.alt;
  if (alt && typeof alt === "string") return alt;

  const src = attrs.src;
  if (src && typeof src === "string") {
    // 简单粗暴地提取路径最后一部分作为文件名
    // 无论是 agent-asset://path/to/file.mp3 还是 http://host/file.mp3
    const parts = src.split(/[?#]/)[0].split("/");
    const last = parts.pop();
    if (last && last.trim()) return last;
  }

  return "氛围音乐";
});

// 判定是否为音频标签
const isAudio = computed(() => props.tagName.toLowerCase() === "audio");

// 判定是否为 SVG 相关标签
const isSvgTag = computed(() => {
  const tag = props.tagName.toLowerCase();
  return [
    "svg",
    "circle",
    "ellipse",
    "line",
    "path",
    "polygon",
    "polyline",
    "rect",
    "text",
    "g",
    "defs",
    "symbol",
    "use",
    "animate",
    "animateTransform",
    "animateMotion",
    "mpath",
    "set",
  ].includes(tag);
});

// 判定是否为“隐形”音频 (导致用户无法控制)
const isHiddenAudio = computed(() => {
  if (!isAudio.value) return false;
  const style = props.attributes.style || "";
  const hasNoControls = props.attributes.controls === undefined;
  const isDisplayNone =
    style.includes("display: none") || style.includes("display:none");
  const isVisibilityHidden =
    style.includes("visibility: hidden") || style.includes("visibility:hidden");

  return isDisplayNone || isVisibilityHidden || hasNoControls;
});

// 计算初始音量
const updateAudioVolume = () => {
  if (!audioRef.value || !chatSettings?.value) return;

  // 1. 获取原始内容自带的音量 (HTML 属性 volume 范围是 0.0 到 1.0)
  // 如果未设置，则基数为 1.0
  const rawVolumeAttr = props.attributes.volume;
  const baseVolume =
    rawVolumeAttr !== undefined ? parseFloat(rawVolumeAttr) : 1.0;

  // 2. 获取全局和智能体配置 (0-100)
  const globalVolume =
    chatSettings.value.uiPreferences?.globalMediaVolume ?? 80;
  const agentVolume =
    currentAgent?.value?.interactionConfig?.defaultMediaVolume ?? 100;

  // 3. 计算最终音量并限流在 [0, 1] 之间
  const finalVolume = baseVolume * (globalVolume / 100) * (agentVolume / 100);
  audioRef.value.volume = Math.max(0, Math.min(1, finalVolume));
};

onMounted(() => {
  if (isAudio.value && audioRef.value) {
    const el = audioRef.value;

    // 初始化状态
    updateAudioVolume();
    isPlaying.value = !el.paused;
    isMuted.value = el.muted;

    const handlePlay = () => (isPlaying.value = true);
    const handlePause = () => (isPlaying.value = false);
    const handleVolumeChange = () => (isMuted.value = el.muted);
    const handleTimeUpdate = () => (currentTime.value = el.currentTime);
    const handleLoadedMetadata = () => (duration.value = el.duration);

    // 事件监听
    el.addEventListener("play", handlePlay);
    el.addEventListener("pause", handlePause);
    el.addEventListener("volumechange", handleVolumeChange);
    el.addEventListener("timeupdate", handleTimeUpdate);
    el.addEventListener("loadedmetadata", handleLoadedMetadata);

    cleanupAudioListeners = () => {
      el.removeEventListener("play", handlePlay);
      el.removeEventListener("pause", handlePause);
      el.removeEventListener("volumechange", handleVolumeChange);
      el.removeEventListener("timeupdate", handleTimeUpdate);
      el.removeEventListener("loadedmetadata", handleLoadedMetadata);
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }
});

onBeforeUnmount(() => {
  cleanupAudioListeners?.();
  cleanupAudioListeners = null;
});

// 监听全局音量变化
watch(
  () => chatSettings?.value?.uiPreferences?.globalMediaVolume,
  () => {
    updateAudioVolume();
  }
);

const togglePlay = () => {
  if (!audioRef.value) return;
  if (audioRef.value.paused) {
    audioRef.value.play();
  } else {
    audioRef.value.pause();
  }
};

const stopAudio = () => {
  if (!audioRef.value) return;
  audioRef.value.pause();
  audioRef.value.currentTime = 0;
};

const handleSeek = (val: number) => {
  if (!audioRef.value) return;
  audioRef.value.currentTime = val;
};

const formatTime = (seconds: number) => {
  if (isNaN(seconds)) return "00:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
};

// 验证标签名是否合法
// HTML 标签名必须以字母开头,只能包含字母、数字、连字符和下划线
// 参考：https://html.spec.whatwg.org/multipage/custom-elements.html#valid-custom-element-name
const isValidTagName = (tag: string): boolean => {
  // 基本规则：以字母开头，后跟字母、数字、连字符或下划线
  return /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(tag);
};

// 危险标签黑名单：即便语法合法也不允许渲染的标签
const DANGEROUS_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "base",
  "meta",
  "link",
  "form",
  "input",
  "button",
  "select",
  "textarea",
  "frame",
  "frameset",
  "applet",
]);

// 内联 style 属性安全清理
// 过滤可能导致布局逃逸或覆盖宿主 UI 的 CSS 属性
const DANGEROUS_STYLE_PATTERNS = [
  /position\s*:\s*(fixed|sticky)/gi, // 脱离正常文档流，覆盖宿主 UI
  /z-index\s*:\s*\d{4,}/gi, // 过大的 z-index（4 位数以上）
  // 注意：不拦截 top/left/right/bottom，因为 position:absolute 是相对父元素定位（安全）
  // position:fixed/sticky 已被拦截，contain:layout 兜底防止逃逸
];

const sanitizeInlineStyle = (styleStr: string): string => {
  if (!styleStr || typeof styleStr !== "string") return "";
  let sanitized = styleStr;
  for (const pattern of DANGEROUS_STYLE_PATTERNS) {
    pattern.lastIndex = 0; // 重置 regex 状态
    sanitized = sanitized.replace(pattern, "/* blocked */");
  }
  return sanitized;
};

// 安全的标签名：非法或危险标签名退化为 span
const safeTagName = computed(() => {
  const tag = props.tagName.toLowerCase();

  // 检查是否在黑名单中
  // 仅在未显式允许危险 HTML 时进行检查
  const isDangerousAllowed =
    props.allowDangerousHtml ?? context?.allowDangerousHtml?.value ?? false;

  if (
    artifactScope &&
    ["script", "iframe", "object", "embed", "frame"].includes(tag)
  )
    return "span";
  if (DANGEROUS_TAGS.has(tag) && !isDangerousAllowed) {
    console.warn(
      `[GenericHtmlNode] Dangerous tag blocked: "${props.tagName}", fallback to <span>. Set allowDangerousHtml to true to bypass.`
    );
    return "span";
  }

  if (isValidTagName(props.tagName)) {
    return props.tagName;
  }

  // 非法标签名，使用 span 包裹，并在控制台警告
  console.warn(
    `[GenericHtmlNode] Invalid tag name detected: "${props.tagName}", fallback to <span>`
  );
  return "span";
});

// 为特定标签自动添加 Markdown 样式类
const computedClass = computed(() => {
  const classes: string[] = [];

  // 如果用户提供了 class，先添加
  if (props.attributes.class) {
    classes.push(props.attributes.class);
  }

  // 为特定的 HTML 标签添加 Markdown 样式
  // 这样可以让 HTML 块内的这些元素保持与 Markdown 元素相同的视觉效果
  if (props.tagName === "blockquote") {
    classes.push("markdown-blockquote");
  }

  return classes.length > 0 ? classes.join(" ") : undefined;
});

// 验证属性名是否合法
const isValidAttributeName = (name: string): boolean => {
  // 属性名必须以字母或下划线开头（HTML5 实际上允许更多，但为了安全起见我们限制严格一点）
  // 绝对不能以数字开头，这会导致 setAttribute 报错
  return /^[a-zA-Z_][a-zA-Z0-9_\-:]*$/.test(name);
};

// 过滤和处理属性
// 移除可能有安全风险的属性，并处理特殊属性
const filteredAttributes = computed(() => {
  const attrs: Record<string, any> = {};

  for (const [key, value] of Object.entries(props.attributes)) {
    // 首先检查属性名是否合法
    if (!isValidAttributeName(key)) {
      continue;
    }

    const lowerKey = key.toLowerCase();

    // 跳过危险属性
    if (lowerKey === "data-message-resource") continue;
    if (lowerKey.startsWith("on")) {
      // 跳过事件处理器（如 onclick, onload 等）
      continue;
    }

    // 跳过 class，因为我们在 computedClass 中统一处理
    if (lowerKey === "class") {
      continue;
    }

    // 过滤 javascript: 协议的 URL 属性
    const isUrlAttr = ["src", "href", "action", "formaction", "data"].includes(
      lowerKey
    );
    if (
      isUrlAttr &&
      typeof value === "string" &&
      value.toLowerCase().trim().startsWith("javascript:")
    ) {
      console.warn(
        `[GenericHtmlNode] Blocked javascript: URL in attribute "${key}"`
      );
      continue;
    }

    // 处理特殊属性
    if (lowerKey === "style") {
      attrs.style = sanitizeInlineStyle(value);
    } else if (lowerKey === "id") {
      // 保持 ID 原始值
      attrs.id = value;
    } else if (isUrlAttr && typeof value === "string") {
      const tag = props.tagName.toLowerCase();
      const source = value.trim();
      if (
        resources &&
        tag === "a" &&
        lowerKey === "href" &&
        isResourceLink(source)
      ) {
        attrs.href = "#";
        attrs["data-message-resource"] = source;
        continue;
      }
      if (
        resources &&
        tag === "img" &&
        lowerKey === "src" &&
        isResourceMedia(source)
      ) {
        attrs["data-message-resource"] = source;
        continue;
      }
      // 1. 解析业务资产链接（包括 agent-asset:// 和 【file::assetId】等占位符）
      let resolved = value;
      if (context?.resolveAsset) {
        resolved = context.resolveAsset(value);
      }

      // 2. 兜底处理本地路径转换 (file:// -> asset://)
      // 这样可以确保即便业务钩子没处理 file 协议，渲染器也能正常加载本地资源
      attrs[key] = resolveLocalPath(resolved);
    } else {
      // 其他属性直接传递
      attrs[key] = value;
    }
  }

  // 确保传入的 id prop 也能生效（如果 attributes 中没有的话）
  if (props.id && !attrs.id) {
    attrs.id = props.id;
  }

  return attrs;
});

// AST 模式按节点解析 src，缺失图片与整段 HTML 预处理共用占位。
const missingImageHtml = computed(() => {
  const attrs = filteredAttributes.value;
  if (
    props.tagName.toLowerCase() !== "img" ||
    typeof attrs.src !== "string" ||
    !attrs.src.startsWith("agent-asset://")
  ) {
    return "";
  }
  const image = document.createElement("img");
  for (const [key, value] of Object.entries(attrs)) {
    image.setAttribute(key, String(value));
  }
  image.className = computedClass.value || "";
  return createMissingImagePlaceholder(attrs.src, image);
});
</script>

<style scoped>
.generic-node-wrapper {
  position: relative;
  display: inline-block;
  max-width: 100%;
  /* 防止内联样式逃逸：限制子元素的布局影响范围 */
  contain: layout style;
}

.generic-node-wrapper.is-transparent {
  /*
     透明模式：让包装层在布局上“消失”，子元素直接参与父级布局。
     这解决了嵌套 HTML 标签时 absolute 定位参照物偏移的问题。
  */
  display: contents;
}

.generic-node-wrapper.has-hidden-audio {
  display: block;
  margin: 8px 0;
}

/* 兜底音频控制器样式 */
.audio-fallback-ctrl {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 12px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  width: fit-content;
  min-width: 320px;
  max-width: 1000px;
  transition: all 0.3s ease;
}

.audio-fallback-ctrl:hover {
  border-color: var(--el-color-primary);
}

.ctrl-main {
  display: flex;
  align-items: center;
  gap: 12px;
}

.ctrl-info {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--el-text-color-regular);
}

.ctrl-info .icon-v {
  color: var(--el-color-primary);
}

.ctrl-info .label {
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

.ctrl-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ctrl-status {
  margin-left: auto;
  font-size: 11px;
}

.ctrl-progress {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 20px;
}

.audio-slider {
  flex: 1;
  height: 20px;
  --el-slider-button-size: 10px;
}

.time-display {
  font-family: var(--el-font-family-mono, monospace);
  font-size: 10px;
  color: var(--el-text-color-secondary);
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 65px;
  justify-content: flex-end;
}

.time-display .separator {
  opacity: 0.5;
}

.playing-tag {
  color: var(--el-color-success);
  display: flex;
  align-items: center;
  gap: 4px;
}

.playing-tag::before {
  content: "";
  display: inline-block;
  width: 6px;
  height: 6px;
  background-color: currentColor;
  border-radius: 50%;
  animation: pulse 1.5s infinite;
}

.paused-tag {
  color: var(--el-text-color-placeholder);
}

@keyframes pulse {
  0% {
    transform: scale(0.8);
    opacity: 0.5;
  }

  50% {
    transform: scale(1.2);
    opacity: 1;
  }

  100% {
    transform: scale(0.8);
    opacity: 0.5;
  }
}

/* 为 HTML 块内的 blockquote 添加 Markdown 样式 */
.markdown-blockquote {
  margin: 12px 0;
  padding: 8px 16px;
  border: none;
  border-left: 3px solid
    var(
      --md-blockquote-border-color,
      color-mix(in srgb, var(--primary-color) 65%, transparent)
    );
  background-color: var(--md-blockquote-bg-color, var(--hover-bg));
  color: var(--md-blockquote-color, var(--text-color-light));
  font-style: var(--md-blockquote-font-style, inherit);
  box-shadow: var(--md-blockquote-box-shadow, none);
  border-radius: var(--md-blockquote-border-radius, 0 4px 4px 0);
}
/* 引用的文字覆写同时作用于实际段落内容。 */
.markdown-blockquote :deep(.markdown-paragraph-content) {
  color: var(
    --md-blockquote-color,
    var(--md-paragraph-color, var(--text-color-light))
  );
}
</style>
