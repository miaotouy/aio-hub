<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useElementSize } from "@vueuse/core";
import { VueDraggableNext } from "vue-draggable-next";
import { Home, Plus, X, PanelRightClose, GripVertical } from "lucide-vue-next";
import { useResizable } from "@/composables/useResizable";
import { useChatWorkspace } from "../../composables/ui/useChatWorkspace";
import {
  MIN_PANE_WIDTH,
  START_VIEW,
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
const body = ref<HTMLElement>();
const { height: bodyHeight } = useElementSize(body);
defineExpose({ bodyHeight });
const tabs = computed(() =>
  workspace.panels.value.filter((p) => p.placement === "pane")
);
const viewType = computed(
  () =>
    tabs.value.find((tab) => tab.id === workspace.activeView.value)?.type ??
    START_VIEW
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
    class="chat-side-pane chat-pane"
    :class="{ overlay }"
    :data-mode="overlay ? 'overlay' : 'split'"
    :data-view="viewType"
    :style="{ width: `${shownWidth}px` }"
    :role="overlay ? 'dialog' : 'complementary'"
    :aria-modal="overlay || undefined"
    aria-label="聊天功能区"
    @keydown="keydown"
  >
    <div
      v-if="!overlay"
      class="pane-resize chat-pane-resize"
      role="separator"
      aria-label="调整功能区宽度"
      aria-orientation="vertical"
      @mousedown="startPaneResize"
    />
    <header class="pane-toolbar chat-pane-toolbar">
      <button
        type="button"
        class="icon-button chat-pane-tool"
        data-action-id="home"
        aria-label="功能起始页"
        :aria-pressed="workspace.activeView.value === 'start'"
        title="功能起始页"
        @click="workspace.showStartPage"
      >
        <Home :size="16" />
      </button>
      <div
        class="tabs-scroll chat-pane-tabs-scroll"
        role="tablist"
        aria-label="已打开的功能"
      >
        <VueDraggableNext
          v-model="orderedTabs"
          class="tabs chat-pane-tabs"
          handle=".tab-grip"
          :force-fallback="true"
          :fallback-on-body="true"
        >
          <div
            v-for="(tab, index) in tabs"
            :key="tab.id"
            class="pane-tab chat-pane-tab"
            :data-view="tab.type"
            :class="{ active: workspace.activeView.value === tab.id }"
          >
            <GripVertical
              class="tab-grip chat-pane-tab-grip"
              :size="12"
              aria-hidden="true"
            />
            <button
              type="button"
              role="tab"
              class="chat-pane-tab-label"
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
              class="tab-close chat-pane-tab-close"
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
        class="icon-button chat-pane-tool"
        data-action-id="add"
        aria-label="打开功能"
        title="打开功能"
        @click="workspace.showStartPage"
      >
        <Plus :size="16" />
      </button>
      <button
        type="button"
        class="icon-button chat-pane-tool"
        data-action-id="collapse"
        aria-label="收起功能区"
        title="收起功能区"
        @click="workspace.setExpanded(false)"
      >
        <PanelRightClose :size="16" />
      </button>
    </header>
    <div ref="body" class="pane-body chat-pane-body">
      <ChatSidePaneStartPage v-show="workspace.activeView.value === 'start'" />
      <template v-for="type in sharedPanelTypes" :key="type">
        <div
          v-if="workspace.workspaceUi.value[type]"
          v-show="workspace.activeView.value === type"
          class="panel-content chat-pane-panel"
          :data-view="type"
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
            class="panel-content chat-pane-panel"
            :data-view="panel.type"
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
.chat-pane {
  flex-shrink: 0;
  position: relative;
  z-index: 2;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--chat-pane-bg, var(--card-bg));
  border-left: var(
    --chat-pane-border,
    var(--border-width) solid var(--border-color)
  );
  border-radius: var(--chat-pane-radius, 0);
  box-sizing: border-box;
  backdrop-filter: blur(var(--chat-pane-blur, var(--ui-blur)));
}
.chat-pane:where([data-mode="overlay"]) {
  background: var(--chat-pane-bg, var(--floating-card-bg));
  position: absolute;
  top: 0;
  right: 0;
  z-index: 20;
  box-shadow: var(--chat-pane-overlay-shadow, var(--el-box-shadow-light));
}
.chat-pane-toolbar {
  height: var(--chat-pane-toolbar-height, 44px);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--chat-pane-toolbar-gap, 3px);
  padding: var(--chat-pane-toolbar-padding, 0 6px);
  background: var(--chat-pane-toolbar-bg, transparent);
  border-bottom: var(
    --chat-pane-toolbar-border,
    var(--border-width) solid var(--border-color)
  );
  border-radius: var(--chat-pane-toolbar-radius, 0);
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
.chat-pane-tool {
  width: var(--chat-pane-tool-width, 28px);
  height: var(--chat-pane-tool-height, 28px);
  color: var(--chat-pane-tool-color, var(--text-color-light));
  background: var(--chat-pane-tool-bg, transparent);
  border-radius: var(--chat-pane-tool-radius, 5px);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.chat-pane-tool:where(:hover, [aria-pressed="true"]) {
  background: var(--chat-pane-tool-active-bg, var(--hover-bg));
  color: var(--chat-pane-tool-active-color, var(--primary-color));
}
.chat-pane-tabs-scroll {
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: thin;
}
.chat-pane-tabs {
  display: flex;
  width: max-content;
  min-height: var(--chat-pane-tabs-height, 36px);
  align-items: center;
  gap: var(--chat-pane-tabs-gap, 2px);
  padding: var(--chat-pane-tabs-padding, 0);
  background: var(--chat-pane-tabs-bg, transparent);
  border-radius: var(--chat-pane-tabs-radius, 0);
}
.chat-pane-tab {
  display: flex;
  align-items: center;
  gap: var(--chat-pane-tab-gap, 0);
  background: var(--chat-pane-tab-bg, transparent);
  border-radius: var(--chat-pane-tab-radius, 5px);
  padding: var(--chat-pane-tab-padding, 0 3px);
  height: var(--chat-pane-tab-height, 30px);
  max-width: var(--chat-pane-tab-max-width, 180px);
}
.chat-pane-tab:where(:hover) {
  background: var(
    --chat-pane-tab-hover-bg,
    var(--chat-pane-tab-bg, transparent)
  );
}
.chat-pane-tab:where(.active) {
  background: var(--chat-pane-tab-active-bg, var(--active-bg, var(--hover-bg)));
  color: var(--chat-pane-tab-active-color, var(--primary-color));
}
.chat-pane-tab:where(.active) button {
  color: var(--chat-pane-tab-active-color, var(--primary-color));
}
.chat-pane-tab-label {
  max-width: var(--chat-pane-tab-label-max-width, 140px);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  padding: var(--chat-pane-tab-label-padding, 4px);
}
.chat-pane-tab-close {
  display: flex;
  padding: 4px;
  border-radius: var(--chat-pane-tab-close-radius, 4px);
}
.chat-pane-tab-close:where(:hover) {
  background: var(--chat-pane-tab-close-hover-bg, var(--hover-bg));
}
.chat-pane-tab-grip {
  cursor: grab;
  flex-shrink: 0;
  color: var(--text-color-light);
}
.chat-pane-body,
.chat-pane-panel {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.chat-pane-body {
  background: var(--chat-pane-body-bg, transparent);
  border-radius: var(--chat-pane-body-radius, 0);
}
.chat-pane-panel {
  height: 100%;
  background: var(--chat-pane-panel-bg, transparent);
  border-radius: var(--chat-pane-panel-radius, 0);
}
.chat-pane-resize {
  position: absolute;
  left: calc(var(--chat-pane-resize-width, 6px) / -2);
  top: 0;
  bottom: 0;
  width: var(--chat-pane-resize-width, 6px);
  background: var(--chat-pane-resize-bg, transparent);
  cursor: col-resize;
  z-index: 5;
}
.chat-pane-resize:where(:hover) {
  background: var(--chat-pane-resize-hover-bg, var(--primary-color));
}
</style>
