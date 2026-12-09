<script setup lang="ts">
import { computed, inject } from "vue";
import type { MessageAction } from "@/shared/content-transform";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import ActionButtonNode from "@/tools/rich-text-renderer/components/nodes/ActionButtonNode.vue";
import { getMessageActionSendTitle } from "@/tools/rich-text-renderer/composables/useMessageAction";
import { graphMessageActionsKey } from "../composables/graphMessageActions";

const props = defineProps<{
  message: ChatMessageNode;
  actions: MessageAction[];
  full?: boolean;
}>();
const graph = inject(graphMessageActionsKey);
const agentStore = useAgentStore();
const { currentAgentId } = useLlmChatUiState();
const context = computed(() => {
  const agentId = props.message.metadata?.agentId ?? currentAgentId.value;
  return {
    messageId: props.message.id,
    sessionId: graph?.value.sessionId,
    readonly: graph?.value.readonly ?? true,
    hasChildren: props.message.childrenIds.length > 0,
    createBranch: agentId
      ? agentStore.getAgentById(agentId)?.interactionConfig
          ?.sendButtonCreateBranch
      : false,
  };
});
const floating = computed(() => !props.full && graph?.value.floating);
const visibleActions = computed(() =>
  props.full
    ? props.actions
    : props.actions.slice(0, props.actions.length > 4 ? 3 : 4)
);
const hasSend = computed(() => props.actions.some((a) => a.action === "send"));
</script>

<template>
  <div class="graph-message-actions nodrag nopan" @click.stop @dblclick.stop>
    <button
      v-if="floating"
      type="button"
      class="options-trigger"
      aria-haspopup="dialog"
      @click="graph?.open(message.id, $event)"
    >
      {{ actions.length }} 个选项
    </button>
    <template v-else>
      <div
        class="options-list"
        :class="{ 'is-full': full, nowheel: full }"
        aria-label="消息选项"
      >
        <ActionButtonNode
          v-for="(action, index) in visibleActions"
          :key="`${message.id}:${index}`"
          :node-id="`${message.id}:${index}`"
          v-bind="action"
          :context="context"
          compact
        />
        <button
          v-if="!full && actions.length > 4"
          type="button"
          class="options-trigger"
          aria-haspopup="dialog"
          @click="graph?.open(message.id, $event)"
        >
          全部 {{ actions.length }} 项
        </button>
      </div>
      <div v-if="hasSend" class="options-hint">
        {{ getMessageActionSendTitle(context) }}
      </div>
    </template>
  </div>
</template>

<style scoped>
.graph-message-actions {
  margin-top: 2px;
  min-width: 0;
}
.options-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.options-list.is-full {
  display: flex;
  flex-wrap: wrap;
  max-height: 240px;
  overflow-y: auto;
  padding: 3px;
}
.options-trigger {
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  background: var(--container-bg);
  color: var(--text-color);
  font: inherit;
  font-size: 12px;
  min-height: 30px;
  padding: 5px 10px;
  cursor: pointer;
}
.options-trigger:hover {
  border-color: var(--primary-color);
}
.options-trigger:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}
.options-hint {
  margin-top: 5px;
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--text-color-light);
}
</style>
