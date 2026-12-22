<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import SidebarPortrait from "./SidebarPortrait.vue";
import { useSidebarPortrait } from "./sidebarPortrait";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { useLlmChatStore } from "../../stores/llmChatStore";
import type {
  PortraitState,
  SidebarPortraitSettings,
} from "@/shared/chat/types/settings";
import { computed, onUnmounted, ref, watch } from "vue";
import { ChevronRight } from "lucide-vue-next";
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import { useChatWorkspace } from "../../composables/ui/useChatWorkspace";
import { chatPanelDefinitions } from "./panelDefinitions";
import {
  getOriginDisplayName,
  getTaskStatePresentation,
  isActiveTaskState,
} from "@/tools/sub-agent/components/backgroundTaskPresentation";
const props = defineProps<{
  preview?: { config: SidebarPortraitSettings; src?: string; editing: boolean };
}>();
const emit = defineEmits<{
  adjust: [patch: Partial<SidebarPortraitSettings>];
}>();
const workspace = useChatWorkspace();
const { settings } = useChatSettings();
const chat = useLlmChatStore();
const state = ref<PortraitState>("idle");
const {
  config: liveConfig,
  src: liveSrc,
  agent,
} = useSidebarPortrait(
  () => settings.value.uiPreferences.sidebarPortraits,
  state
);
const config = computed(() => props.preview?.config ?? liveConfig.value);
const src = computed(() => (props.preview ? props.preview.src : liveSrc.value));
const activity = computed<PortraitState>(() => {
  if (props.preview) return "idle";
  if (
    !config.value.images.tool &&
    !config.value.images.thinking &&
    !config.value.images.reply &&
    !config.value.images.error
  )
    return "idle";
  const path = chat.currentActivePath;
  const leaf = path[path.length - 1];
  if (leaf?.status === "error") return "error";
  if (
    !chat.currentBranchGenerationNodeId &&
    !chat.currentSessionWaitingApproval
  )
    return "idle";
  if (
    leaf?.role === "tool" ||
    chat.currentSessionWaitingApproval ||
    leaf?.metadata?.toolCallsRequested?.some((call) =>
      ["pending", "executing", "awaiting_approval"].includes(call.status)
    )
  )
    return "tool";
  return leaf?.role === "assistant" &&
    leaf.content.some((part) => part.type === "text" && part.text)
    ? "reply"
    : "thinking";
});
watch(
  [activity, () => agent.value?.id, workspace.sessionId],
  ([next, id, session], [, previous, oldSession], cleanup) => {
    if (id !== previous || session !== oldSession || next === "error") {
      state.value = next;
      return;
    }
    const timer = setTimeout(() => (state.value = next), 350);
    cleanup(() => clearTimeout(timer));
  },
  { immediate: true }
);
const taskVersion = ref(0);
onUnmounted(subAgentTasks.subscribe(() => taskVersion.value++));
const taskList = computed(() => {
  void taskVersion.value;
  return subAgentTasks.listTasks();
});
const activeTaskCount = computed(
  () => taskList.value.filter((task) => isActiveTaskState(task.state)).length
);
const children = computed(() => {
  const tasks = taskList.value.filter(
    (t) => t.parentSessionId === workspace.sessionId.value && t.childSessionId
  );
  return tasks.filter(
    (task, index) =>
      tasks.findIndex(
        (other) => other.childSessionId === task.childSessionId
      ) === index
  );
});
</script>
<template>
  <div class="pane-start">
    <SidebarPortrait
      v-if="src"
      :src="src"
      :config="config"
      :editing="preview?.editing"
      @adjust="emit('adjust', $event)"
      class="pane-portrait"
      :class="{ above: config.order === 'top' }"
      :style="{ flexBasis: config.height + '%' }"
    />
    <div class="pane-actions" :inert="!!preview">
      <h3>打开功能</h3>
      <button
        class="launcher"
        type="button"
        @click="workspace.openPanel('parameters')"
      >
        <component :is="chatPanelDefinitions.parameters.icon" :size="19" />
        <span
          ><strong>{{ chatPanelDefinitions.parameters.title }}</strong
          ><small>{{
            chatPanelDefinitions.parameters.description
          }}</small></span
        >
        <ChevronRight :size="16" />
      </button>
      <button
        class="launcher"
        type="button"
        @click="workspace.openPanel('tasks')"
      >
        <component :is="chatPanelDefinitions.tasks.icon" :size="19" />
        <span
          ><strong>{{ chatPanelDefinitions.tasks.title }}</strong
          ><small
            >{{ chatPanelDefinitions.tasks.description
            }}<template v-if="activeTaskCount > 0">
              · 进行中 {{ activeTaskCount }}</template
            ></small
          ></span
        >
        <ChevronRight :size="16" />
      </button>
      <button
        class="launcher"
        type="button"
        @click="workspace.openPanel('workspace')"
      >
        <component :is="chatPanelDefinitions.workspace.icon" :size="19" />
        <span>
          <strong>{{ chatPanelDefinitions.workspace.title }}</strong>
          <small>{{ chatPanelDefinitions.workspace.description }}</small>
        </span>
        <ChevronRight :size="16" />
      </button>
      <h4>{{ chatPanelDefinitions.companion.title }}</h4>
      <p v-if="!children.length">当前会话的子任务会显示在这里。</p>
      <button
        v-for="task in children"
        :key="task.childSessionId"
        class="launcher"
        type="button"
        @click="
          workspace.openPanel('companion', {
            childSessionId: task.childSessionId,
            taskId: task.taskId,
            title: getOriginDisplayName(task.targetAgent),
          })
        "
      >
        <component :is="chatPanelDefinitions.companion.icon" :size="19" />
        <span
          ><strong>{{ getOriginDisplayName(task.targetAgent) }}</strong
          ><small
            >{{ getTaskStatePresentation(task.state).label }} ·
            {{ task.lastOperationSummary }}</small
          ></span
        >
        <ChevronRight :size="16" />
      </button>
    </div>
  </div>
</template>
<style scoped>
.pane-start {
  height: 100%;
  overflow: auto;
  display: flex;
  flex-direction: column;
  container-type: size;
  box-sizing: border-box;
  color: var(--text-color);
}
.pane-actions {
  flex: none;
  padding: 24px 16px;
}
.pane-portrait {
  flex: 0 1 auto;
  order: 1;
  margin-top: auto;
}
.pane-portrait.above {
  order: -1;
  margin: 0;
}
@container (max-height:345px) {
  .pane-portrait {
    display: none;
  }
}
h3 {
  font-size: 16px;
  margin: 0 0 18px;
}
h4 {
  font-size: 12px;
  color: var(--text-color-light);
  margin: 30px 10px 10px;
  font-weight: 500;
}
p {
  font-size: 13px;
  color: var(--text-color-light);
  margin: 14px 10px;
  line-height: 1.7;
}
.launcher {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 10px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--text-color);
  text-align: left;
  cursor: pointer;
}
.launcher:hover {
  background: var(--hover-bg);
}
.launcher:focus-visible {
  outline: 2px solid var(--primary-color);
}
.launcher > svg {
  flex-shrink: 0;
  color: var(--text-color-light);
}
.launcher > span {
  flex: 1;
  min-width: 0;
}
strong {
  display: block;
  font-size: 13px;
  font-weight: 500;
}
small {
  display: block;
  margin-top: 5px;
  font-size: 12px;
  color: var(--text-color-light);
  line-height: 1.6;
}
</style>
