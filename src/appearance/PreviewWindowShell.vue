<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import {
  House,
  Puzzle,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Trash2,
  Minus,
  Square,
  X,
  Menu,
  Settings,
  UserRound,
  Moon,
  Download,
  Headphones,
} from "lucide-vue-next";
import { useTitleBarTarget } from "@/composables/useTitleBarSlot";
import type { RailMode, ShellPalette } from "@/shared/windowShell";
import iconBlack from "@/assets/aio-icon-black.svg";
import iconWhite from "@/assets/aio-icon-white.svg";
import AppearanceSlot from "./AppearanceSlot.vue";

const props = defineProps<{
  rail: RailMode;
  palette?: ShellPalette;
  dark: boolean;
  interactive: boolean;
}>();
const emit = defineEmits<{ toggle: [] }>();
const titleTarget = useTitleBarTarget();
const collapsed = computed(() => props.rail === "icons");
const tabs = [
  [House, "主页"],
  [Puzzle, "扩展"],
  [MessagesSquare, "LLM 对话"],
] as const;
</script>
<template>
  <div
    class="preview-frame"
    :class="palette && `shell-palette shell-${palette}`"
  >
    <div class="preview-title" inert>
      <div class="brand">
        <img :src="dark ? iconWhite : iconBlack" alt="" width="24" />AIO Hub
      </div>
      <Menu v-if="rail === 'hidden'" class="menu" :size="16" />
      <div ref="titleTarget" class="module-slot"></div>
      <span class="fallback-title"><MessagesSquare :size="18" />LLM 对话</span>
      <div class="controls">
        <UserRound /><Moon /><Download /><Headphones /><Settings /><Minus /><Square /><X />
      </div>
    </div>
    <div v-if="rail !== 'hidden'" class="preview-rail">
      <div class="tabs" inert>
        <div v-for="[icon, name] of tabs" :key="name" class="tab">
          <component :is="icon" :size="20" /><span v-if="!collapsed">{{
            name
          }}</span>
        </div>
      </div>
      <AppearanceSlot name="shell.rail.bottom" :rail-collapsed="collapsed" />
      <div class="actions">
        <button
          type="button"
          :disabled="!interactive"
          :title="collapsed ? '预览展开模块栏' : '预览折叠模块栏'"
          @click="emit('toggle')"
        >
          <PanelLeftOpen v-if="collapsed" :size="16" /><PanelLeftClose
            v-else
            :size="16"
          />
        </button>
        <Trash2 v-if="!collapsed" :size="16" />
      </div>
    </div>
  </div>
</template>
<style scoped>
.preview-frame {
  position: absolute;
  inset: 0;
  color: var(--sidebar-text);
  container: preview-frame / inline-size;
  pointer-events: none;
}
.preview-frame::before {
  content: "";
  position: absolute;
  inset: 0;
  background: var(--shell-background, var(--sidebar-bg));
  clip-path: polygon(
    0 0,
    100% 0,
    100% var(--titlebar-height),
    var(--rail) var(--titlebar-height),
    var(--rail) 100%,
    0 100%
  );
}
.preview-title,
.brand,
.controls,
.module-slot,
.tab,
.actions {
  display: flex;
  align-items: center;
}
.preview-title {
  position: relative;
  height: var(--titlebar-height);
  white-space: nowrap;
}
.brand {
  gap: 8px;
  padding-inline: 12px;
  font-size: 16px;
  font-weight: bold;
  letter-spacing: 0.5px;
}
.controls svg,
.menu {
  width: 16px;
  height: 16px;
  margin-inline: 15px;
}
.module-slot {
  flex: 1;
  min-width: 0;
  margin-inline: min(4cqw, 52px);
  justify-content: center;
}
.fallback-title {
  display: flex;
  align-items: center;
  gap: 8px;
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
}
@container preview-frame (max-width: 800px) {
  .brand {
    display: none;
  }
  .fallback-title {
    left: 12px;
    transform: none;
  }
  .menu ~ .fallback-title {
    left: 58px;
  }
}
.module-slot:has(> *) + .fallback-title {
  display: none;
}
.preview-rail {
  position: absolute;
  inset: var(--titlebar-height) auto 0 0;
  display: flex;
  flex-direction: column;
  width: var(--rail);
}
.tabs {
  flex: 1;
  padding-top: 20px;
  overflow: hidden;
}
.tab {
  height: 56px;
  gap: 12px;
  padding-left: 22px;
}
.tab:last-child {
  background: var(--shell-selected, var(--primary-color-light));
  color: var(--primary-color);
  box-shadow: inset 3px 0 var(--primary-color);
}
.actions {
  height: 62px;
  flex: none;
  border-top: 1px solid var(--border-color);
  padding-inline: 16px;
  justify-content: space-between;
}
.actions button {
  color: inherit;
  border: 1px solid var(--border-color);
  background: var(--card-bg);
  border-radius: 50%;
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
}
.actions button:enabled {
  pointer-events: auto;
  cursor: pointer;
}
.actions button:enabled:hover {
  background: var(--shell-hover, var(--hover-bg));
}
</style>
