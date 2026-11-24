<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onUnmounted, ref } from "vue";
import { ChevronRight } from "lucide-vue-next";
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import { useChatWorkspace } from "../../composables/ui/useChatWorkspace";
import { chatPanelDefinitions } from "./panelDefinitions";
import {
  getOriginDisplayName,
  getTaskStatePresentation,
  isActiveTaskState,
} from "@/tools/sub-agent/components/backgroundTaskPresentation";
const workspace = useChatWorkspace();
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
    <h3>打开功能</h3>
    <button
      class="launcher"
      type="button"
      @click="workspace.openPanel('parameters')"
    >
      <component :is="chatPanelDefinitions.parameters.icon" :size="19" />
      <span
        ><strong>{{ chatPanelDefinitions.parameters.title }}</strong
        ><small>{{ chatPanelDefinitions.parameters.description }}</small></span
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
</template>
<style scoped>
.pane-start {
  height: 100%;
  overflow: auto;
  padding: 24px 16px;
  box-sizing: border-box;
  color: var(--text-color);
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
