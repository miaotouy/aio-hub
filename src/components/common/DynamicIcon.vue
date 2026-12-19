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
  <span ref="wrapperRef" class="dynamic-icon-wrapper" :style="wrapperStyle">
    <!-- 成功加载：SVG -->
    <span
      v-if="isSvg && renderedSvgContent && !hasFailed"
      class="dynamic-icon"
      v-html="renderedSvgContent"
      v-bind="$attrs"
    />
    <!-- 成功加载：Image -->
    <img
      v-else-if="iconUrl && !hasFailed"
      :src="iconUrl"
      class="dynamic-icon"
      :class="{ 'load-failed': hasFailed }"
      @error="handleImageError"
      v-bind="$attrs"
    />
    <!-- 兜底逻辑 -->
    <span v-else class="dynamic-icon-fallback">
      {{ fallbackText }}
    </span>
  </span>
</template>

<script setup lang="ts">
import { toRefs, ref, watch, computed, onMounted, onUnmounted, getCurrentInstance } from "vue";
import { useThemeAwareIcon } from "@composables/useThemeAwareIcon";

const props = defineProps({
  src: {
    type: String,
    required: true,
  },
  alt: {
    type: String,
    default: "",
  },
  size: [Number, String],
  lazy: {
    type: Boolean,
    default: false,
  },
});

const { src, alt } = toRefs(props);

// 懒加载控制
const shouldLoad = ref(!props.lazy);
const wrapperRef = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

onMounted(() => {
  if (props.lazy) {
    observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) {
        shouldLoad.value = true;
        observer?.disconnect();
        observer = null;
      }
    });
    if (wrapperRef.value) {
      observer.observe(wrapperRef.value);
    }
  }
});

onUnmounted(() => {
  if (observer) {
    observer.disconnect();
  }
});

// 唯一化 SVG 内部 id，避免同一图标渲染多次时 <defs>/渐变 id 冲突导致填充失效
const instanceUid = getCurrentInstance()?.uid ?? Math.floor(Math.random() * 1e6);
const svgIdPrefix = `di-${instanceUid}`;

function uniquifySvgIds(svg: string, prefix: string): string {
  if (!svg.includes("id=")) return svg;
  const idMap = new Set<string>();
  let result = svg.replace(/\bid\s*=\s*["']([^"']+)["']/gi, (_, id) => {
    idMap.add(id);
    return `id="${prefix}-${id}"`;
  });
  if (idMap.size === 0) return svg;

  result = result.replace(/url\(\s*(['"]?)#([^'")]+)\1\s*\)/gi, (m, q, id) =>
    idMap.has(id) ? `url(${q}#${prefix}-${id}${q})` : m
  );
  result = result.replace(/\b(xlink:href|href)\s*=\s*["']#([^"']+)["']/gi, (m, attr, id) =>
    idMap.has(id) ? `${attr}="#${prefix}-${id}"` : m
  );
  return result;
}

// 只有当 shouldLoad 为 true 时，才将真实的 src 传递给 useThemeAwareIcon
const effectiveSrc = computed(() => (shouldLoad.value ? src.value : ""));
const { isSvg, svgContent, iconUrl } = useThemeAwareIcon(effectiveSrc);

const renderedSvgContent = computed(() =>
  svgContent.value ? uniquifySvgIds(svgContent.value, svgIdPrefix) : ""
);

const hasFailed = ref(false);

const handleImageError = () => {
  hasFailed.value = true;
};

// 兜底文字
const fallbackText = computed(() => {
  if (alt.value) {
    return alt.value.charAt(0);
  }
  return ""; // 如果没有 alt，则为空白占位符
});

// 当 src 变化时，重置失败状态
watch(
  src,
  (newSrc) => {
    hasFailed.value = false;
    // 如果新 src 为空，直接进入失败状态，显示兜底
    if (!newSrc) {
      hasFailed.value = true;
    }
  },
  { immediate: true }
);

const wrapperStyle = computed(() => {
  const size = props.size;
  if (size == null || size === "") return;
  const length = typeof size === "number" || /^\d+(?:\.\d+)?$/.test(size)
    ? `${size}px`
    : size;
  return { width: length, height: length, flexShrink: 0 };
});
</script>

<style scoped>
.dynamic-icon-wrapper {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  vertical-align: middle;
  overflow: hidden; /* 确保子元素不会溢出圆角 */
  /* 修复在部分弹窗中导致背景/壁纸不可见的渲染 Bug */
  /* 通过创建新的堆叠上下文和合成层来隔离组件渲染 */
  isolation: isolate;
  transform: translateZ(0);
}

/* 图标容器统一样式 */
.dynamic-icon {
  display: inline-block;
  color: var(--el-text-color-primary);
  width: 100%;
  height: 100%;
}

.dynamic-icon:where(img) {
  object-fit: contain;
}

.dynamic-icon.load-failed {
  visibility: hidden;
}

.dynamic-icon:not(img) :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}

.dynamic-icon-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--container-bg);
  border-radius: 8px;
  border: var(--border-width) solid var(--border-color);
  color: var(--text-color-secondary);
  font-weight: 600;
  text-transform: uppercase;
  box-sizing: border-box;
}
</style>
