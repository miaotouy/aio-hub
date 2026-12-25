<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useElementSize } from "@vueuse/core";
import {
  type Activity,
  type Condition,
  type Placement,
  type SlotId,
} from "@/shared/chat/appearance";
import { provideAppearance, type AssetOwner } from "./session";
import type { AppearanceIR } from "./compile";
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
  agent?: AssetOwner;
  selected?: string;
  slot?: SlotId;
  target?: string;
  variant?: Condition | "";
  activity: Activity;
  dark: boolean;
  narrow: boolean;
  detached: boolean;
}>();
const emit = defineEmits<{
  pick: [key: string];
  adjust: [key: string, patch: Partial<Placement>];
}>();
const { attrs } = provideAppearance({
  ir: computed(() => props.ir),
  agent: () => props.agent,
  activity: () => props.activity,
  dark: () => props.dark,
  get detached() {
    return props.detached;
  },
  edit:
    props.selected === undefined
      ? undefined
      : {
          selected: () => props.selected ?? "",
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
const nav = computed(
  () =>
    (overview && !props.narrow) ||
    props.slot?.startsWith("nav.") ||
    (!props.narrow &&
      props.ir.layers.some((i) =>
        (i.patch?.slot ?? i.layer.slot).startsWith("nav.")
      ))
);
const pane = computed(
  () =>
    (overview && !props.narrow) ||
    props.slot?.startsWith("pane.") ||
    (!props.narrow &&
      props.ir.layers.some((i) =>
        (i.patch?.slot ?? i.layer.slot).startsWith("pane.")
      ))
);
const canvas = computed(() => {
  const w =
    (props.narrow ? 400 : 820) + (nav.value ? 280 : 0) + (pane.value ? 340 : 0);
  const scale = Math.min(width.value / w, height.value / 680) || 1;
  return {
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
      class="sample chat-root"
      :class="{ 'alternate-theme': dark !== isDark }"
      v-bind="attrs"
      :style="canvas"
    >
      <AppearanceSlot name="root.background" /><AppearanceSlot
        name="root.foreground"
      />
      <div class="chat-shell">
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
          :data-pane="pane ? 'split' : 'closed'"
          :data-detached="detached"
        >
          <div class="chat-area" data-view="linear" :data-detached="detached">
            <div class="chat-content">
              <AppearanceSlot name="area.background" />
              <AppearanceSlot name="area.foreground" />
              <PreviewTopbar :agent="agent" :pane="pane" :detached="detached" />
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
          <aside v-if="pane" class="chat-pane" data-mode="split">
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
  background: var(--workspace-surface, var(--bg-color));
}
.sample.alternate-theme {
  --paper: light-dark(#f1f5fa, #1b2430);
  --ink: light-dark(#273443, #e8edf4);
  --glass: color-mix(in srgb, var(--paper) 88%, transparent);
  --card-bg: var(--glass);
  --text-color: var(--ink);
  --text-color-primary: var(--ink);
  --text-color-secondary: color-mix(in srgb, var(--ink) 82%, var(--paper));
  --text-color-light: color-mix(in srgb, var(--ink) 68%, var(--paper));
  --container-bg: var(--paper);
  --border-color: color-mix(in srgb, var(--ink) 16%, transparent);
  color: var(--ink);
  background: var(--paper);
}
.chat-shell,
.chat-workspace {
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
  flex: 0 0 280px;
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
  flex: 0 0 340px;
  background: var(--chat-pane-bg, var(--card-bg));
  border-left: var(--chat-pane-border, 1px solid var(--border-color));
}
.chat-pane-body {
  flex: 1;
  min-height: 0;
}
</style>
