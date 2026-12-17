<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onBeforeUnmount, onErrorCaptured, onMounted, provide, ref } from "vue";
import type {
  PreviewArtifact,
  PreviewEnvironment,
} from "@/shared/chat/preview-artifacts";
import ChatPreviewArtifact from "./ChatPreviewArtifact.vue";

// Each isolated viewport owns a single immutable job. Its host handles cancellation and timeout.
const props = defineProps<{
  artifact: PreviewArtifact;
  width: number;
  environment: PreviewEnvironment;
}>();
const emit = defineEmits<{
  paintable: [];
  ready: [result: { height: number; warnings: string[] }];
  failed: [reason: string];
}>();
provide("screenshotMode", ref(true));
const root = ref<HTMLElement>();
const warnings = new Set<string>();
const capture = {
  dark: props.environment.dark,
  warn(message: string) {
    if (warnings.size < 10) warnings.add(message.slice(0, 200));
  },
};
let finished = false;
let painted = false;
let settling = false;
let observer: MutationObserver | undefined;
let animationFrame = 0;
function dispose() {
  finished = true;
  observer?.disconnect();
  cancelAnimationFrame(animationFrame);
}
function fail(reason: unknown) {
  if (finished) return;
  dispose();
  emit("failed", reason instanceof Error ? reason.message : String(reason));
}
onErrorCaptured((error) => {
  fail(error);
  return false;
});
onBeforeUnmount(dispose);

function mountedContent(el: HTMLElement) {
  if (el.querySelector('[data-artifact-frame="loading"]')) return false;
  switch (props.artifact.mode) {
    case "interactive":
      return !!el.querySelector("[data-artifact-frame]");
    case "svg":
      return !!el.querySelector<HTMLImageElement>(".artifact-svg")?.complete;
    case "message": {
      const renderer = el.querySelector(".rich-text-renderer");
      return !!(renderer?.childElementCount || renderer?.textContent?.trim());
    }
  }
}
function pending(el: HTMLElement) {
  return !!el.querySelector(
    '[data-render-pending], [data-artifact-frame]:not([data-artifact-frame="ready"]), .image-container > .loading-placeholder'
  );
}
function frame() {
  return new Promise<void>((resolve) => {
    animationFrame = requestAnimationFrame(() => resolve());
  });
}
async function settle(el: HTMLElement) {
  // Layout tasks (including Mermaid) can add images, fonts and new tasks.
  await frame();
  if (finished) return;
  const images = Array.from(el.querySelectorAll("img"));
  const broken: HTMLImageElement[] = [];
  await Promise.all([
    document.fonts?.ready,
    ...images.map(async (image) => {
      if (image.loading === "lazy") image.loading = "eager";
      try {
        await image.decode();
      } catch {
        broken.push(image);
      }
    }),
  ]);
  if (finished) return;
  await frame();
  if (finished) return;
  settling = false;
  // A retry can replace an image node while the preceding decode is in flight.
  const current = el.querySelectorAll("img");
  if (
    pending(el) ||
    current.length !== images.length ||
    images.some((img, i) => current[i] !== img)
  ) {
    check();
    return;
  }
  for (const image of broken)
    capture.warn(`图片加载失败：${image.alt || "内嵌图片"}`);
  for (const label of el.querySelectorAll(
    ".image-container .error-placeholder__resource"
  )) {
    capture.warn(`图片加载失败：${label.textContent?.trim() || "内嵌图片"}`);
  }
  if (el.querySelector(".mermaid-error")) capture.warn("Mermaid 图表渲染失败");
  if (el.querySelector(".katex-error")) capture.warn("公式渲染失败");
  const height = Math.ceil(
    Math.max(el.scrollHeight, el.getBoundingClientRect().height)
  );
  if (!height) return fail("作品没有可见高度，请检查内容或设置作品高度");
  dispose();
  emit("ready", { height, warnings: [...warnings] });
}
function check() {
  const el = root.value;
  if (finished || settling || !el || !mountedContent(el)) return;
  if (!painted) {
    painted = true;
    emit("paintable");
  }
  if (!pending(el)) {
    settling = true;
    void settle(el).catch(fail);
  }
}
onMounted(() => {
  if (finished || !root.value) return;
  if (!props.artifact.source.trim())
    return fail("作品内容为空，请写入内容后重试");
  observer = new MutationObserver(check);
  observer.observe(root.value, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-render-pending", "data-artifact-frame"],
  });
  check();
});
</script>

<template>
  <div
    ref="root"
    class="chat-visual-preview"
    :class="{ dark: environment.dark }"
    :style="{
      width: `${width}px`,
      fontFamily: environment.fontFamily,
      fontSize: `${environment.fontSize}px`,
      lineHeight: environment.lineHeight,
      letterSpacing: `${environment.letterSpacing}px`,
    }"
    @load.capture="check"
    @error.capture="check"
  >
    <ChatPreviewArtifact
      :artifact="artifact"
      :renderer="environment.renderer"
      :style-options="environment.styleOptions"
      :llm-think-rules="environment.llmThinkRules"
      :capture="capture"
    />
  </div>
</template>

<style scoped>
.chat-visual-preview {
  display: flow-root;
  color: var(--text-color);
  background: var(--card-bg);
}
</style>
