<script setup lang="ts">
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { MessageProcessSlot } from "../../utils/messageProcesses";
import type {
  MessagePresentationGroup,
  MessagePresentationRow,
} from "../../utils/messagePresentation";
import MessageRow from "./MessageRow.vue";
import MessageProcessStep from "./MessageProcessStep.vue";

defineProps<{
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
defineEmits<{ "select-segment": [id: string] }>();
</script>

<template>
  <MessageProcessStep
    v-for="member in process.members"
    :key="member.id"
    :data-message-id="member.id"
    :eager="
      screenshotMode ||
      ['waiting', 'generating', 'queued'].includes(member.status) ||
      (!!process.active &&
        member === process.members[process.members.length - 1])
    "
  >
    <MessageRow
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
