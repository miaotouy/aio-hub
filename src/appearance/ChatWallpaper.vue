<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, inject, ref, watch } from "vue";
import { useWindowWallpaper } from "@/composables/useWindowShell";
import { sessionKey } from "./session";

const props = defineProps<{
  host: "window" | "preview" | "workspace" | "input";
}>();
const { ir, wallpaper } = inject(sessionKey)!;
const windowTarget = useWindowWallpaper();
const target = computed(() =>
  props.host === "window" && ir.value.allowShell ? windowTarget?.value : null
);
const preview = props.host === "preview";
const detached = props.host === "workspace" || props.host === "input";
const image = computed(() =>
  wallpaper.value.kind === "image" ? wallpaper.value.url : undefined
);
const failed = ref(false);
watch(image, () => {
  failed.value = false;
});
</script>
<template>
  <!-- 主窗沿用 body 的壁纸；预览和分离组件在自己的画布上取景。 -->
  <div
    v-if="
      (preview && !ir.allowShell) ||
      (host !== 'window' && wallpaper.kind === 'global')
    "
    class="chat-wallpaper is-global"
    :class="{
      'detached-wallpaper': detached,
      'in-workspace': host === 'workspace',
    }"
    aria-hidden="true"
  />
  <Teleport
    v-if="wallpaper.kind !== 'global'"
    :to="target || 'body'"
    :disabled="!target"
  >
    <div
      class="chat-wallpaper"
      :class="{
        'is-snow': wallpaper.kind === 'snow',
        'preview-local': preview && !ir.allowShell,
        'detached-wallpaper': detached,
        'in-workspace': host === 'workspace',
      }"
      :style="ir.variables"
      aria-hidden="true"
    >
      <img
        v-if="wallpaper.kind === 'image' && !failed"
        :key="wallpaper.url"
        :src="wallpaper.url"
        alt=""
        :style="{ opacity: wallpaper.opacity }"
        @error="failed = true"
      />
    </div>
  </Teleport>
  <span
    v-if="
      preview &&
      (failed ||
        (wallpaper.kind === 'global' && ir.wallpaper.source !== 'global'))
    "
    class="wallpaper-error"
    >壁纸加载失败，请重新选择图片</span
  >
</template>
<style scoped>
.chat-wallpaper {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: -2;
  background: var(--chat-wallpaper-base, rgb(var(--bg-color-rgb)));
}
.is-global {
  background: transparent;
}
.is-global::before {
  content: "";
  position: absolute;
  inset: 0;
  background: var(--wallpaper-url) center / var(--wallpaper-size)
    var(--wallpaper-repeat);
  opacity: var(--wallpaper-opacity);
  transform: var(--wallpaper-tile-transform);
}
.preview-local {
  inset: var(--titlebar-height) 0 0 var(--rail);
  border-top-left-radius: 10px;
}
.detached-wallpaper {
  border-radius: inherit;
  z-index: -1;
}
.in-workspace {
  z-index: 0;
}
.chat-wallpaper img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.is-snow {
  background: linear-gradient(
    168deg,
    light-dark(#a7cbe8, #132640) 12%,
    light-dark(#ffe5d8, #856d86) 74%
  );
}
.is-snow::before {
  content: "";
  position: absolute;
  right: 8%;
  top: 15%;
  width: min(13%, 116px);
  aspect-ratio: 1;
  border-radius: 50%;
  background: #fff6dc;
  box-shadow:
    0 0 52px 18px #ffe7ca57,
    0 0 120px 44px #ffdfcf36;
  opacity: var(--opt-moonlight, 85%);
}
.is-snow::after {
  content: "";
  position: absolute;
  inset: 0;
  background: url("./assets/snow-mountains.svg") center bottom / 100% 52%
    no-repeat;
  opacity: 0.58;
}
.wallpaper-error {
  position: absolute;
  z-index: 10;
  inset: auto auto 12px 12px;
  padding: 6px 12px;
  border-radius: 6px;
  background: var(--floating-card-bg);
  color: var(--text-color);
}
</style>
