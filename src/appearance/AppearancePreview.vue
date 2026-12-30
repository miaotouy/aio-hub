<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { provideTitleBarSlot } from "@/composables/useTitleBarSlot";
import { railWidths, type RailMode } from "@/shared/windowShell";
import {
  canSplitPane,
  DEFAULT_PANE_WIDTH,
  paneWidthLimit,
} from "@/tools/llm-chat/types/workspace";
import PreviewWindowShell from "./PreviewWindowShell.vue";
import { computed, ref, watch } from "vue";
import { useElementSize } from "@vueuse/core";
import {
  type Activity,
  type Condition,
  type Interaction,
  type Placement,
} from "@/shared/chat/appearance";
import { provideAppearance, type AssetOwner } from "./session";
import type { AppearanceIR } from "./compile";
import ChatWallpaper from "./ChatWallpaper.vue";
import AppearanceSlot from "./AppearanceSlot.vue";
import { useTheme } from "@/composables/useTheme";
import SessionToolbar from "@/tools/llm-chat/components/sidebar/SessionToolbar.vue";
import ChatNavigationFrame from "@/tools/llm-chat/components/sidebar/ChatNavigationFrame.vue";
import SessionItem from "@/tools/llm-chat/components/sidebar/SessionItem.vue";
import ChatSidePaneStartPage from "@/tools/llm-chat/components/workspace/ChatSidePaneStartPage.vue";
import ChatPaneToolbar from "@/tools/llm-chat/components/workspace/ChatPaneToolbar.vue";
import { useChatContentWidth } from "@/tools/llm-chat/composables/ui/useChatAreaLayout";
import PreviewInput from "./PreviewInput.vue";
import PreviewTopbar from "./PreviewTopbar.vue";
import PreviewMessages from "./PreviewMessages.vue";
const props = defineProps<{
  ir: AppearanceIR;
  previewImages?: Record<string, string>;
  agent?: AssetOwner;
  selected?: string;
  rail?: RailMode;
  nav?: boolean;
  pane?: boolean;
  windowWidth: number;
  target?: string;
  variant?: Condition | "";
  activity: Activity;
  interactions?: Interaction[];
  dark: boolean;
  detached: boolean;
}>();
const emit = defineEmits<{
  pick: [key: string];
  measure: [width: number];
  toggleRail: [];
  closePane: [];
  adjust: [key: string, patch: Partial<Placement>];
}>();
provideTitleBarSlot();
const { attrs } = provideAppearance({
  ir: computed(() => props.ir),
  preview: true,
  previewImages: props.previewImages,
  agent: () => props.agent,
  activity: () => props.activity,
  interactions: () => props.interactions ?? [],
  dark: () => props.dark,
  get detached() {
    return props.detached;
  },
  edit:
    props.selected === undefined
      ? undefined
      : {
          selected: () => props.selected ?? "",
          measure: (width) => emit("measure", width),
          pick: (key) => emit("pick", key),
          adjust: (key, patch) => emit("adjust", key, patch),
          target: () => props.target ?? "",
          variant: () => props.variant ?? "",
        },
});
const sessions = computed(() =>
  ["山里的第一场雪", "读书笔记", "周末行程"].map((name, index) => {
    const time = new Date(Date.now() - 60000 * (3 + index * 15)).toISOString();
    return {
      name,
      id: `preview-${index}`,
      messageCount: 2 + index * 4,
      displayAgentId: props.agent?.id,
      createdAt: time,
      updatedAt: time,
      lastUserMessageAt: time,
      isFavorite: index === 0,
    };
  })
);
const { isDark } = useTheme();
const contentWidthStyle = useChatContentWidth();
const viewport = ref<HTMLElement>();
const { width, height } = useElementSize(viewport);
const overview = props.selected === undefined;
const rail = computed(() => props.rail ?? "icons");
const nav = computed(() => (overview ? props.windowWidth >= 1000 : props.nav));
const navWidth = 281; // 含会话栏右边线
const workspaceWidth = computed(
  () => props.windowWidth - railWidths[rail.value] - (nav.value ? navWidth : 0)
);
const split = computed(() => canSplitPane(workspaceWidth.value));
const paneVisible = computed(() => (overview ? split.value : props.pane));
const paneWidth = computed(() =>
  Math.min(DEFAULT_PANE_WIDTH, paneWidthLimit(workspaceWidth.value))
);
watch(split, (canSplit) => {
  if (!canSplit && props.pane) emit("closePane");
});
const canvas = computed(() => {
  const w = props.windowWidth;
  const scale = Math.min(width.value / w, height.value / 680) || 1;
  return {
    "--rail": `${railWidths[rail.value]}px`,
    "--preview-nav-width": `${navWidth}px`,
    width: `${w}px`,
    height: `${Math.max(680, Math.min(960, height.value / scale))}px`,
    transform: `translate(-50%, -50%) scale(${scale})`,
    colorScheme: props.dark ? "dark" : "light",
  };
});
</script>
<template>
  <div ref="viewport" class="preview-viewport">
    <div
      class="sample"
      :class="{ 'alternate-theme': dark !== isDark }"
      :style="canvas"
    >
      <ChatWallpaper host="preview" />
      <PreviewWindowShell
        :rail="rail"
        :palette="ir.shell"
        :dark="dark"
        :interactive="!overview"
        @toggle="emit('toggleRail')"
      />
      <div class="chat-root" v-bind="attrs">
        <AppearanceSlot name="root.background" /><AppearanceSlot
          name="root.foreground"
        />
        <div class="chat-shell" :data-nav-collapsed="!nav">
          <div v-if="nav" class="sidebar left-sidebar chat-sidebar">
            <ChatNavigationFrame preview>
              <div class="sessions-sidebar chat-nav-page" data-page="sessions">
                <SessionToolbar
                  preview
                  match-mode="exact"
                  :current-session-id="sessions[0].id"
                  :matching-roots="sessions.length"
                  :total-roots="sessions.length"
                  :empty-sessions-count="0"
                />
                <div class="sessions-list chat-nav-list">
                  <SessionItem
                    v-for="(session, index) in sessions"
                    :key="session.id"
                    :active="index === 0"
                    :session="session"
                    :is-generating="false"
                    :get-field-label="String"
                    :get-role-label="String"
                  />
                </div>
              </div>
            </ChatNavigationFrame>
          </div>
          <div
            class="chat-workspace"
            :data-pane="paneVisible ? (split ? 'split' : 'overlay') : 'closed'"
            :data-detached="detached"
          >
            <div class="chat-area" data-view="linear" :data-detached="detached">
              <div class="chat-content">
                <AppearanceSlot name="area.background" />
                <AppearanceSlot name="area.foreground" />
                <PreviewTopbar
                  :agent="agent"
                  :pane="!!paneVisible"
                  :detached="detached"
                />
                <div class="message-list-wrapper chat-transcript">
                  <AppearanceSlot name="transcript.background" />
                  <AppearanceSlot name="transcript.foreground" />
                  <PreviewMessages :agent="agent" />
                </div>
                <PreviewInput
                  :style="contentWidthStyle"
                  :activity="activity"
                  :detached="detached"
                />
              </div>
            </div>
            <div v-if="paneVisible && !split" class="chat-pane-scrim"></div>
            <aside
              v-if="paneVisible"
              class="chat-pane"
              :data-mode="split ? 'split' : 'overlay'"
              :style="{ width: `${paneWidth}px` }"
            >
              <AppearanceSlot
                v-for="name of [
                  'pane.background',
                  'pane.foreground',
                  'pane.top',
                  'pane.bottom',
                ] as const"
                :key="name"
                :name="name"
              />
              <ChatPaneToolbar inert at-start />
              <div class="pane-body chat-pane-body">
                <ChatSidePaneStartPage preview />
              </div>
            </aside>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
<style scoped src="../tools/llm-chat/components/chatAreaLayout.css"></style>
<style scoped>
.preview-viewport {
  position: relative;
  overflow: hidden;
  height: var(--preview-height, clamp(310px, 44vh, 580px));
  background: var(--input-bg);
  border: 1px solid var(--border-color);
  border-radius: 10px;
}
.sample {
  position: absolute;
  inset: 50% auto auto 50%;
  font-size: 14px;
  line-height: 1.5;
  isolation: isolate;
  overflow: hidden;
  user-select: none;
  color: var(--text-color);
  background: rgb(var(--bg-color-rgb));
}
.sample.alternate-theme {
  --paper: light-dark(#f1f5fa, #1b2430);
  --ink: light-dark(#273443, #e8edf4);
  --chat-wallpaper-base: var(--paper);
  --card-bg: color-mix(
    in srgb,
    var(--paper) calc(var(--card-opacity, 1) * 100%),
    transparent
  );
  --sidebar-bg: color-mix(
    in srgb,
    var(--paper) calc(var(--sidebar-opacity, 1) * 100%),
    transparent
  );
  --sidebar-text: var(--ink);
  --text-color: var(--ink);
  --text-color-primary: var(--ink);
  --text-color-secondary: color-mix(in srgb, var(--ink) 82%, var(--paper));
  --text-color-light: color-mix(in srgb, var(--ink) 68%, var(--paper));
  --container-bg: color-mix(
    in srgb,
    var(--paper) calc(var(--overlay-opacity, 1) * 100%),
    transparent
  );
  --border-color: color-mix(in srgb, var(--ink) 16%, transparent);
  color: var(--ink);
  background: var(--paper);
}
.chat-root {
  position: absolute;
  inset: var(--titlebar-height) 0 0 var(--rail);
  overflow: hidden;
  isolation: isolate;
  border-top-left-radius: 10px;
}
.chat-shell,
.chat-workspace {
  position: relative;
  display: flex;
  height: 100%;
  min-width: 0;
  flex: 1;
}

.chat-shell {
  pointer-events: none;
}
.chat-area,
.chat-content,
.chat-transcript,
.chat-pane {
  position: relative;
  isolation: isolate;
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
}
.chat-area {
  flex: 1;
  overflow: hidden;
}
.chat-content,
.chat-pane {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.chat-workspace {
  background: var(--chat-main-bg, transparent);
}
.chat-shell > .chat-sidebar {
  flex: 0 0 var(--preview-nav-width);
  border-right: 1px solid var(--border-color);
  box-sizing: border-box;
  min-width: 0;
}
.sessions-sidebar {
  height: 100%;
}
.chat-nav-list {
  display: grid;
  padding: 8px;
  gap: 6px;
}
.chat-pane {
  flex: none;
  background: var(--chat-pane-bg, var(--card-bg));
  border-left: var(--chat-pane-border, 1px solid var(--border-color));
}
.chat-pane-scrim {
  position: absolute;
  inset: 0;
  background: var(--overlay-bg);
  z-index: 1;
}
.chat-pane[data-mode="overlay"] {
  position: absolute;
  inset: 0 0 0 auto;
  z-index: 2;
  backdrop-filter: blur(var(--ui-blur));
}
.chat-pane-body {
  flex: 1;
  min-height: 0;
}
</style>
