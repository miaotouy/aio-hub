<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onMounted } from "vue";
import type { AppearanceSample } from "@/shared/runtime/visual-preview";
import { compileAppearance, emptyBook } from "./compile";
import { builtinProfiles } from "./presets";
import AppearancePreview from "./AppearancePreview.vue";
const props = defineProps<{
  sample: AppearanceSample;
  width: number;
  height: number;
  dark: boolean;
}>();
const emit = defineEmits<{
  paintable: [];
  ready: [result: { height: number; warnings: string[] }];
}>();
const ir = compileAppearance(emptyBook(), builtinProfiles, props.sample.book);
onMounted(async () => {
  const warnings: string[] = [];
  await new Promise(requestAnimationFrame);
  // The chat renderer schedules its initial block layout independently of Vue.
  emit("paintable");
  const start = performance.now();
  while (
    document.querySelector("[data-render-pending]") ||
    !document
      .querySelector(".chat-message-original .rich-text-renderer")
      ?.textContent?.trim()
  ) {
    if (performance.now() - start > 3000) {
      warnings.push("示例消息仍在排版");
      break;
    }
    await new Promise(requestAnimationFrame);
  }
  if (!ir.profile?.base || ir.profile.base === "follow")
    warnings.push(
      "试摆使用默认底图。要检查继承效果，请在 base 指定内置预设 ID"
    );
  else if (ir.profile.base !== "none" && !ir.base)
    warnings.push("试摆仅载入内置预设，未找到基础预设：" + ir.profile.base);
  await Promise.all([
    document.fonts.ready,
    ...Object.entries(props.sample.images).map(async ([ref, url]) => {
      const image = new Image();
      image.src = url;
      try {
        await image.decode();
      } catch {
        warnings.push("图片解码失败：" + ref);
      }
    }),
    ...Array.from(document.images, (image) => image.decode().catch(() => {})),
  ]);
  emit("ready", { height: props.height, warnings });
});
</script>
<template>
  <AppearancePreview
    class="appearance-capture"
    :ir="ir"
    :window-width="width"
    :activity="sample.activity"
    :interactions="sample.interactions"
    :preview-images="sample.images"
    :dark="dark"
    :detached="false"
  />
</template>
<style scoped>
.appearance-capture {
  --preview-height: 100vh;
  border: 0;
  border-radius: 0;
}
.appearance-capture :deep(*) {
  animation-duration: 0s !important;
  animation-delay: 0s !important;
  transition: none !important;
}
</style>
