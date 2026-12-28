<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
-->
<script setup lang="ts">
import { useOverlayZIndex } from "@/composables/useDialogZIndex";
import { nextTick, ref, watch } from "vue";
import { X } from "lucide-vue-next";
import { useReleaseNotesViewerStore } from "../releaseNotesViewerStore";
import { useGuidedFlowStore } from "@/stores/guidedFlowStore";
import UpgradeReleaseNotesStep from "./UpgradeReleaseNotesStep.vue";

const viewer = useReleaseNotesViewerStore();
const guidedFlowStore = useGuidedFlowStore();
const { zIndex } = useOverlayZIndex(() => viewer.visible);
const panelRef = ref<HTMLElement | null>(null);

watch(
  () => viewer.visible,
  async (visible) => {
    if (!visible) return;
    await nextTick();
    panelRef.value?.focus({ preventScroll: true });
  }
);

watch(
  () => guidedFlowStore.hasActiveFlow,
  (hasActiveFlow) => {
    if (hasActiveFlow) viewer.close();
  }
);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="viewer.visible"
      class="release-notes-viewer"
      data-overlay-layer
      :style="{ zIndex }"
      data-testid="release-notes-viewer"
      @click.self="viewer.close"
      @keydown.esc="viewer.close"
    >
      <section
        ref="panelRef"
        class="release-notes-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="release-notes-panel-title"
        tabindex="-1"
      >
        <header class="release-notes-panel__header">
          <h2 id="release-notes-panel-title">更新档案</h2>
          <button type="button" aria-label="关闭版本说明" @click="viewer.close">
            <X :size="18" />
          </button>
        </header>

        <div class="release-notes-panel__content" data-scroll-owner="viewer">
          <UpgradeReleaseNotesStep
            :versions="viewer.versions"
            :primary-version="viewer.primaryVersion"
          />
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.release-notes-viewer {
  position: fixed;
  inset: var(--titlebar-height, 0px) 0 0;
  display: flex;
  min-width: 0;
  min-height: 0;
  justify-content: flex-end;
  overflow: hidden;
  background: rgba(var(--backdrop-bg-rgb), 0.24);
  backdrop-filter: blur(var(--ui-blur));
  -webkit-backdrop-filter: blur(var(--ui-blur));
}

.release-notes-panel {
  --archive-inline-padding: clamp(16px, 3vw, 24px);
  display: flex;
  width: min(860px, calc(100vw - 24px));
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  border-left: var(--border-width) solid var(--border-color);
  background-color: var(--floating-card-bg);
  box-shadow: -20px 0 56px rgb(0 0 0 / 18%);
  outline: none;
}

.release-notes-panel__header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  border-bottom: 1px solid var(--border-color);
  padding: 10px var(--archive-inline-padding);
}

.release-notes-panel__header h2 {
  margin: 0;
  color: var(--text-color);
  font-size: 17px;
  font-weight: 600;
}

.release-notes-panel__header button {
  display: grid;
  width: 34px;
  height: 34px;
  flex: none;
  place-items: center;
  border: 1px solid var(--control-border-color);
  border-radius: 9px;
  background: var(--input-bg);
  color: var(--text-color-secondary);
  cursor: pointer;
}

.release-notes-panel__header button:hover {
  border-color: var(--primary-color);
  color: var(--primary-color);
}

.release-notes-panel__content {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow: hidden;
  padding: 16px var(--archive-inline-padding);
}

@media (max-width: 620px) {
  .release-notes-panel {
    width: 100%;
    border-left: 0;
  }
}

@media (prefers-reduced-transparency: reduce) {
  .release-notes-viewer {
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
}
</style>
