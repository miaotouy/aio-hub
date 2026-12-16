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
  <Teleport to="body">
    <transition name="fade">
      <div
        v-if="visible"
        v-show="isVisible"
        class="video-viewer-overlay"
        :style="{ zIndex }"
        @click.self="handleClose"
        role="dialog"
        aria-modal="true"
        :aria-label="displayTitle"
        tabindex="-1"
        ref="overlayRef"
      >
        <div class="video-viewer-container">
          <!-- 顶部栏 -->
          <div class="viewer-header">
            <span class="viewer-title">{{ displayTitle }}</span>
            <slot name="actions" />
            <button class="close-btn" @click="handleClose">
              <X />
            </button>
          </div>

          <!-- 播放器区域 -->
          <div class="player-wrapper">
            <VideoPlayer
              v-if="visible"
              :src="src"
              :title="displayTitle"
              :autoplay="true"
              :poster="poster"
              :global-hotkey="true"
            />
          </div>
        </div>
      </div>
    </transition>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from "vue";
import { usePageActivity } from "@/composables/usePageActivity";
import { useOverlayZIndex } from "@/composables/useDialogZIndex";
import { useOverlayFocus } from "@/composables/useOverlayFocus";
import { X } from "lucide-vue-next";
import VideoPlayer from "./VideoPlayer.vue";

const props = defineProps<{
  visible: boolean;
  src: string;
  title?: string;
  poster?: string;
}>();

const emit = defineEmits<{
  (e: "update:visible", value: boolean): void;
  (e: "close"): void;
}>();

const isPageActive = usePageActivity();
const isVisible = computed(() => props.visible && isPageActive.value);
const { zIndex } = useOverlayZIndex(() => isVisible.value);
const overlayRef = ref<HTMLElement | null>(null);
const { isTopmost } = useOverlayFocus(overlayRef, () => isVisible.value);

const displayTitle = computed(() => {
  if (props.title) return props.title;
  if (!props.src) return "视频预览";
  try {
    const urlParts = props.src.split(/[/\\]/);
    let name = urlParts.pop() || "";
    name = name.split("?")[0];
    return decodeURIComponent(name) || "视频预览";
  } catch {
    return "视频预览";
  }
});

function handleClose() {
  emit("update:visible", false);
  emit("close");
}

// 播放器先处理全屏退出，剩余 Escape 再关闭当前预览。
function handleGlobalKeydown(e: KeyboardEvent) {
  if (
    isVisible.value &&
    e.key === "Escape" &&
    !e.defaultPrevented &&
    isTopmost() &&
    e.target instanceof Node &&
    overlayRef.value?.contains(e.target)
  ) {
    e.preventDefault();
    e.stopPropagation();
    handleClose();
  }
}

onMounted(() => {
  window.addEventListener("keydown", handleGlobalKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleGlobalKeydown);
});
</script>

<style scoped>
.video-viewer-overlay {
  position: fixed;
  top: var(--titlebar-height, 36px);
  left: 0;
  width: 100vw;
  height: calc(100vh - var(--titlebar-height, 36px));
  background-color: rgba(0, 0, 0, 0.35);
  backdrop-filter: blur(var(--ui-blur));
  display: flex;
  justify-content: center;
  align-items: center;
  outline: none;
}

.video-viewer-container {
  width: 90%;
  height: 90%;
  max-width: 3000px;
  display: flex;
  flex-direction: column;
  background: transparent;
  border-radius: 8px;
  border: var(--border-width) solid var(--border-color);
  overflow: hidden;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);
}

.viewer-header {
  height: 48px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 16px;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(var(--ui-blur));
  color: white;
  flex-shrink: 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.viewer-title {
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.close-btn {
  background: none;
  border: none;
  color: rgba(255, 255, 255, 0.7);
  cursor: pointer;
  padding: 4px;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s;
}

.close-btn:hover {
  color: white;
  background: rgba(255, 255, 255, 0.2);
}

.close-btn svg {
  width: 20px;
  height: 20px;
}

.player-wrapper {
  flex: 1;
  min-height: 0;
  background: black;
  position: relative;
}

/* Transition */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
