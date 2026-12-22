<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { VueDraggableNext } from "vue-draggable-next";
import { Home, Plus, X, PanelRightClose, GripVertical } from "lucide-vue-next";
import { useResizable } from "@/composables/useResizable";
import { useChatWorkspace } from "../../composables/ui/useChatWorkspace";
import {
  MIN_PANE_WIDTH,
  sharedPanelTypes,
  type ChatPanelDescriptor,
} from "../../types/workspace";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { sessionNavigationTitle } from "../../composables/sidebar/sessionNavigation";
import { chatPanelDefinitions } from "./panelDefinitions";
import ChatSidePaneStartPage from "./ChatSidePaneStartPage.vue";
const props = defineProps<{
  visible: boolean;
  overlay: boolean;
  width: number;
  maxWidth: number;
}>();
const workspace = useChatWorkspace();
const store = useLlmChatStore();
function tabTitle(tab: ChatPanelDescriptor) {
  const child =
    tab.childSessionId && store.getSessionIndexById(tab.childSessionId);
  return (
    (child && sessionNavigationTitle(child)) ||
    tab.title ||
    chatPanelDefinitions[tab.type].title
  );
}
const root = ref<HTMLElement>();
const tabs = computed(() =>
  workspace.panels.value.filter((p) => p.placement === "pane")
);
const orderedTabs = computed({
  get: () => tabs.value,
  set: (panels) =>
    workspace.run({
      kind: "reorder",
      sessionId: workspace.sessionId.value,
      panelIds: panels.map((p) => p.id),
    }),
});
const resizeWidth = ref(props.width);
const { isResizing, startResize } = useResizable({
  size: resizeWidth,
  minSize: MIN_PANE_WIDTH,
  maxSize: Infinity,
  direction: "right",
});
function startPaneResize(event: MouseEvent) {
  resizeWidth.value = props.width;
  startResize(event);
}
const dragWidth = computed(() => Math.min(resizeWidth.value, props.maxWidth));
watch(isResizing, (value, previous) => {
  if (previous && !value && !props.overlay && dragWidth.value !== props.width)
    workspace.run({ kind: "width", width: dragWidth.value });
});
const shownWidth = computed(() =>
  isResizing.value ? dragWidth.value : props.width
);
let returnFocus: HTMLElement | null = null;
watch(
  () => props.visible && props.overlay,
  async (open) => {
    if (open) {
      returnFocus = document.activeElement as HTMLElement;
      await nextTick();
      root.value?.querySelector<HTMLButtonElement>("button")?.focus();
    } else if (returnFocus?.isConnected) {
      returnFocus.focus();
      returnFocus = null;
    }
  }
);
function keydown(event: KeyboardEvent) {
  if (event.key === "Escape" && props.overlay) {
    event.preventDefault();
    workspace.setExpanded(false);
  }
  if (event.key === "Tab" && props.overlay) {
    const focusables = Array.from(
      root.value?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]'
      ) ?? []
    ).filter((el) => el.getClientRects().length);
    const first = focusables[0],
      last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
}
function navigateTabs(event: KeyboardEvent, index: number) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? tabs.value.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.value.length) %
          tabs.value.length;
  const tab = tabs.value[next];
  if (tab) {
    workspace.activatePanel(tab.id);
    root.value
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      [next]?.focus();
  }
}
</script>
<template>
  <aside
    ref="root"
    v-show="visible"
    class="chat-side-pane"
    :class="{ overlay }"
    :style="{ width: `${shownWidth}px` }"
    :role="overlay ? 'dialog' : 'complementary'"
    :aria-modal="overlay || undefined"
    aria-label="聊天功能区"
    @keydown="keydown"
  >
    <div
      v-if="!overlay"
      class="pane-resize"
      role="separator"
      aria-label="调整功能区宽度"
      aria-orientation="vertical"
      @mousedown="startPaneResize"
    />
    <header class="pane-toolbar">
      <button
        type="button"
        class="icon-button"
        aria-label="功能起始页"
        :aria-pressed="workspace.activeView.value === 'start'"
        title="功能起始页"
        @click="workspace.showStartPage"
      >
        <Home :size="16" />
      </button>
      <div class="tabs-scroll" role="tablist" aria-label="已打开的功能">
        <VueDraggableNext
          v-model="orderedTabs"
          class="tabs"
          handle=".tab-grip"
          :force-fallback="true"
          :fallback-on-body="true"
        >
          <div
            v-for="(tab, index) in tabs"
            :key="tab.id"
            class="pane-tab"
            :class="{ active: workspace.activeView.value === tab.id }"
          >
            <GripVertical class="tab-grip" :size="12" aria-hidden="true" />
            <button
              type="button"
              role="tab"
              :id="`tab-${tab.sourceSessionId}-${tab.id}`"
              :aria-controls="`panel-${tab.sourceSessionId}-${tab.id}`"
              :aria-selected="workspace.activeView.value === tab.id"
              :tabindex="
                workspace.activeView.value === tab.id ||
                (workspace.activeView.value === 'start' && index === 0)
                  ? 0
                  : -1
              "
              :title="tabTitle(tab)"
              @click="workspace.activatePanel(tab.id)"
              @keydown="navigateTabs($event, index)"
            >
              {{ tabTitle(tab) }}
            </button>
            <button
              type="button"
              class="tab-close"
              :aria-label="`关闭${tabTitle(tab)}`"
              @click="workspace.closePanel(tab.id)"
            >
              <X :size="12" />
            </button>
          </div>
        </VueDraggableNext>
      </div>
      <button
        type="button"
        class="icon-button"
        aria-label="打开功能"
        title="打开功能"
        @click="workspace.showStartPage"
      >
        <Plus :size="16" />
      </button>
      <button
        type="button"
        class="icon-button"
        aria-label="收起功能区"
        title="收起功能区"
        @click="workspace.setExpanded(false)"
      >
        <PanelRightClose :size="16" />
      </button>
    </header>
    <div class="pane-body">
      <ChatSidePaneStartPage v-show="workspace.activeView.value === 'start'" />
      <template v-for="type in sharedPanelTypes" :key="type">
        <div
          v-if="workspace.workspaceUi.value[type]"
          v-show="workspace.activeView.value === type"
          class="panel-content"
          role="tabpanel"
          :id="`panel-${workspace.sessionId.value}-${type}`"
          :aria-labelledby="`tab-${workspace.sessionId.value}-${type}`"
        >
          <component
            v-if="
              type !== 'workspace' ||
              (visible && workspace.activeView.value === type)
            "
            :is="chatPanelDefinitions[type].component"
          />
        </div>
      </template>
      <template
        v-for="(session, sourceId) in workspace.workspaceUi.value.sessions"
        :key="sourceId"
      >
        <template v-for="panel in session.panels" :key="panel.id">
          <div
            v-if="panel.placement === 'pane'"
            v-show="
              sourceId === workspace.sessionId.value &&
              workspace.activeView.value === panel.id
            "
            class="panel-content"
            role="tabpanel"
            :id="`panel-${sourceId}-${panel.id}`"
            :aria-labelledby="`tab-${sourceId}-${panel.id}`"
          >
            <component
              :is="chatPanelDefinitions[panel.type].component"
              :panel="panel"
              :active="
                visible &&
                sourceId === workspace.sessionId.value &&
                workspace.activeView.value === panel.id
              "
            />
          </div>
        </template>
      </template>
    </div>
  </aside>
</template>
<style scoped>
.chat-side-pane {
  flex-shrink: 0;
  position: relative;
  z-index: 2;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--card-bg);
  border-left: var(--border-width) solid var(--border-color);
  box-sizing: border-box;
  backdrop-filter: blur(var(--ui-blur));
}
.chat-side-pane.overlay {
  background: var(--floating-card-bg);
  position: absolute;
  top: 0;
  right: 0;
  z-index: 20;
  box-shadow: var(--el-box-shadow-light);
}
.pane-toolbar {
  height: 44px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 0 6px;
  border-bottom: var(--border-width) solid var(--border-color);
}
button {
  font: inherit;
  cursor: pointer;
  color: var(--text-color-light);
  background: transparent;
  border: 0;
}
button:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}
.icon-button {
  width: 28px;
  height: 28px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.icon-button:hover,
.icon-button[aria-pressed="true"] {
  background: var(--hover-bg);
  color: var(--primary-color);
}
.tabs-scroll {
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: thin;
}
.tabs {
  display: flex;
  width: max-content;
  min-height: 36px;
  align-items: center;
  gap: 2px;
}
.pane-tab {
  display: flex;
  align-items: center;
  border-radius: 5px;
  padding: 0 3px;
  height: 30px;
  max-width: 180px;
}
.pane-tab.active {
  background: var(--active-bg, var(--hover-bg));
  color: var(--primary-color);
}
.pane-tab.active button {
  color: var(--primary-color);
}
.pane-tab [role="tab"] {
  max-width: 140px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  padding: 4px;
}
.tab-close {
  display: flex;
  padding: 4px;
  border-radius: 4px;
}
.tab-close:hover {
  background: var(--hover-bg);
}
.tab-grip {
  cursor: grab;
  flex-shrink: 0;
  color: var(--text-color-light);
}
.pane-body,
.panel-content {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.panel-content {
  height: 100%;
}
.pane-resize {
  position: absolute;
  left: -3px;
  top: 0;
  bottom: 0;
  width: 6px;
  cursor: col-resize;
  z-index: 5;
}
.pane-resize:hover {
  background: var(--primary-color);
}
</style>
