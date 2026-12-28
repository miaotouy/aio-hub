<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import AppearanceSlot from "@/appearance/AppearanceSlot.vue";
import { computed, onUnmounted, ref } from "vue";
import { ChevronRight } from "lucide-vue-next";
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import { useChatWorkspace } from "../../composables/ui/useChatWorkspace";
import { chatPanelDefinitions } from "./panelDefinitions";
import {
  compareTaskPriority,
  getOriginDisplayName,
  getTaskStatePresentation,
  isActiveTaskState,
} from "@/tools/sub-agent/components/backgroundTaskPresentation";
const props = defineProps<{ preview?: boolean }>();
const workspace = props.preview ? undefined : useChatWorkspace();
const taskVersion = ref(0);
if (!props.preview)
  onUnmounted(subAgentTasks.subscribe(() => taskVersion.value++));
const taskList = computed(() => {
  void taskVersion.value;
  return props.preview ? [] : subAgentTasks.listTasks();
});
const activeTaskCount = computed(
  () => taskList.value.filter((task) => isActiveTaskState(task.state)).length
);
const children = computed(() => {
  const tasks = taskList.value.filter(
    (t) => t.parentSessionId === workspace?.sessionId.value && t.childSessionId
  );
  tasks.sort(compareTaskPriority);
  return tasks.filter(
    (task, index) =>
      tasks.findIndex(
        (other) => other.childSessionId === task.childSessionId
      ) === index
  );
});
</script>
<template>
  <div class="pane-start chat-pane-start" data-view="start">
    <AppearanceSlot name="pane.start.top" />
    <div class="pane-actions chat-pane-entries" :inert="preview">
      <h3 class="chat-pane-start-title">打开功能</h3>
      <button
        class="launcher chat-pane-entry"
        data-view="parameters"
        type="button"
        @click="workspace?.openPanel('parameters')"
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
        class="launcher chat-pane-entry"
        data-view="tasks"
        type="button"
        @click="workspace?.openPanel('tasks')"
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
        class="launcher chat-pane-entry"
        data-view="workspace"
        type="button"
        @click="workspace?.openPanel('workspace')"
      >
        <component :is="chatPanelDefinitions.workspace.icon" :size="19" />
        <span>
          <strong>{{ chatPanelDefinitions.workspace.title }}</strong>
          <small>{{ chatPanelDefinitions.workspace.description }}</small>
        </span>
        <ChevronRight :size="16" />
      </button>
      <h4 class="chat-pane-start-section">
        {{ chatPanelDefinitions.companion.title }}
      </h4>
      <p v-if="!children.length" class="chat-pane-start-empty">
        当前会话的子任务会显示在这里。
      </p>
      <button
        v-for="task in children"
        :key="task.childSessionId"
        class="launcher chat-pane-entry"
        data-view="companion"
        type="button"
        @click="
          workspace?.openPanel('companion', {
            childSessionId: task.childSessionId,
            taskId: task.taskId,
            title:
              task.requestPreview || getOriginDisplayName(task.targetAgent),
          })
        "
      >
        <component :is="chatPanelDefinitions.companion.icon" :size="19" />
        <span
          ><strong class="task-title">{{
            task.requestPreview || getOriginDisplayName(task.targetAgent)
          }}</strong>
          <small
            ><template v-if="task.requestPreview"
              >{{ getOriginDisplayName(task.targetAgent) }} · </template
            >{{ getTaskStatePresentation(task.state).label }}</small
          ></span
        >
        <ChevronRight :size="16" />
      </button>
    </div>
    <AppearanceSlot name="pane.start.bottom" />
  </div>
</template>
<style scoped>
.chat-pane-start {
  height: 100%;
  overflow: auto;
  display: flex;
  flex-direction: column;
  container-type: size;
  box-sizing: border-box;
  color: var(--text-color);
  background: var(--chat-pane-start-bg, transparent);
  border-radius: var(--chat-pane-start-radius, 0);
}
.chat-pane-entries {
  flex: none;
  display: grid;
  grid-template-columns: repeat(
    var(--chat-pane-start-columns, 1),
    minmax(0, 1fr)
  );
  gap: var(--chat-pane-start-gap, 0);
  padding: var(--chat-pane-start-padding, 24px 16px);
}
.chat-pane-start-title,
.chat-pane-start-section,
.chat-pane-start-empty {
  grid-column: 1 / -1;
}
.chat-pane-start-title {
  font-size: 16px;
  margin: var(--chat-pane-start-title-margin, 0 0 18px);
}
.chat-pane-start-section {
  font-size: 12px;
  color: var(--text-color-light);
  margin: var(--chat-pane-start-section-margin, 30px 10px 10px);
  font-weight: 500;
}
.chat-pane-start-empty {
  font-size: 13px;
  color: var(--text-color-light);
  /* Grid item margins do not collapse with the section heading. */
  margin: var(--chat-pane-start-empty-margin, 4px 10px 14px);
  line-height: 1.7;
}
.chat-pane-entry {
  width: 100%;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--chat-pane-entry-gap, 12px);
  padding: var(--chat-pane-entry-padding, 12px 10px);
  background: var(--chat-pane-entry-bg, transparent);
  border: var(--chat-pane-entry-border, 1px solid transparent);
  border-radius: var(--chat-pane-entry-radius, 6px);
  color: var(--chat-pane-entry-color, var(--text-color));
  text-align: left;
  cursor: pointer;
}
.chat-pane-entry:where(:hover) {
  background: var(--chat-pane-entry-hover-bg, var(--hover-bg));
}
.chat-pane-entry:focus-visible {
  outline: 2px solid var(--primary-color);
}
.chat-pane-entry > svg {
  flex-shrink: 0;
  color: var(--text-color-light);
}
.chat-pane-entry > span {
  flex: 1;
  min-width: 0;
}
.task-title {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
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
