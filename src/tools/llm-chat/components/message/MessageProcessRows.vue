<script setup lang="ts">
import { computed } from "vue";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { MessageProcessSlot } from "../../utils/messageProcesses";
import type {
  MessagePresentationGroup,
  MessagePresentationRow,
} from "../../utils/messagePresentation";
import { useLlmChatStore } from "../../stores/llmChatStore";
import MessageRow from "./MessageRow.vue";
import MessageProcessStep from "./MessageProcessStep.vue";

const props = defineProps<{
  process: MessageProcessSlot;
  rows: Map<string, MessagePresentationRow>;
  group: MessagePresentationGroup;
  last: boolean;
  screenshotMode: boolean;
  toolbarTarget?: HTMLElement | null;
  rowProps: (
    message: ChatMessageNode,
    row: MessagePresentationRow,
    group: MessagePresentationGroup,
    embedded: boolean,
    last: boolean
  ) => InstanceType<typeof MessageRow>["$props"];
}>();
// Keep the teleported stop action mounted without reserving a blank step.
const store = useLlmChatStore();
function waitingForContent(node: ChatMessageNode) {
  return (
    node.role === "assistant" &&
    (node.status === "waiting" || node.status === "generating") &&
    !node.content.some((part) => part.text.trim()) &&
    !node.metadata?.toolCallsRequested?.length &&
    !node.metadata?.hostedVcpBatches?.length &&
    !node.metadata?.translation &&
    !store.nativeToolPreviews?.has(node.id)
  );
}
// The receipt already shows each request and its parameters. Keep any unpaired or substantive turn.
const visibleMembers = computed(() =>
  props.process.members.filter((node, i, members) => {
    const requests = node.metadata?.toolCallsRequested;
    const next = members[i + 1];
    if (
      node.role !== "assistant" ||
      node.metadata?.toolCallFormat === "native" ||
      node.status !== "complete" ||
      !requests?.length ||
      node.content.some((part) => part.text.trim()) ||
      node.metadata?.hostedVcpBatches?.length ||
      node.metadata?.translation ||
      next?.role !== "tool" ||
      next.parentId !== node.id
    )
      return true;
    const calls = next.metadata?.toolCalls;
    return !requests.every((request) =>
      calls?.some(
        (call) => call.requestId === request.requestId && call.rawArgs
      )
    );
  })
);
defineEmits<{ "select-segment": [id: string] }>();
</script>

<template>
  <MessageProcessStep
    v-for="member in visibleMembers"
    :key="member.id"
    v-show="!waitingForContent(member)"
    :data-message-id="member.id"
    :eager="
      screenshotMode ||
      ['waiting', 'generating', 'queued'].includes(member.status) ||
      (!!process.active &&
        member === process.members[process.members.length - 1])
    "
  >
    <MessageRow
      :process-title="process.title"
      v-bind="
        rowProps(
          member,
          rows.get(member.id)!,
          group,
          true,
          last && member === process.members[process.members.length - 1]
        )
      "
      :toolbar-host="
        member === process.members[process.members.length - 1]
          ? toolbarTarget
          : undefined
      "
      @select-segment="$emit('select-segment', $event)"
    />
  </MessageProcessStep>
</template>
