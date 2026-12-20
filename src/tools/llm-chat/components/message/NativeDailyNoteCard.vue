<script setup lang="ts">
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
import VcpDailyNoteNode from "@/tools/rich-text-renderer/components/nodes/VcpDailyNoteNode.vue";
import type { DailyNoteDisplay } from "@/shared/rich-text/types";

defineProps<{
  nodeId: string;
  note: DailyNoteDisplay;
  defaultToolCallCollapsed?: boolean;
}>();
</script>

<template>
  <RichTextRenderer
    content=""
    :default-tool-call-collapsed="defaultToolCallCollapsed"
  >
    <template #after-content>
      <VcpDailyNoteNode
        :node-id="nodeId"
        :note="note"
        :closed="true"
        :collapsed-by-default="defaultToolCallCollapsed"
      />
    </template>
  </RichTextRenderer>
</template>
