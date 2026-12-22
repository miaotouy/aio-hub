<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  inject,
  provide,
  type ComputedRef,
} from "vue";
import type { CollapseStrategy } from "../screenshot/screenshotTypes";
import {
  resolveToolDisplay,
  toolDisplayPreferences,
} from "@/shared/chat/tool-display";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { ChatSessionDetail } from "@/shared/chat/session";
import { provideAgentAssetContext } from "@/tools/agent-manager/composables/useAgentAssetContext";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { useMessageResources } from "../../composables/features/useMessageResources";
import { processMessageAssetsSync } from "../../utils/agentAssetUtils";
import { nativeRecords } from "../../utils/nativeRecords";
import NativeDailyNoteCard from "./NativeDailyNoteCard.vue";
import MessageFileDialog from "./MessageFileDialog.vue";
const CollectAssetDialog = defineAsyncComponent(
  () => import("@/tools/agent-manager/components/CollectAssetDialog.vue")
);
const props = defineProps<{
  message: ChatMessageNode;
  sessionDetail: ChatSessionDetail | null;
  pairedToolResult?: ChatMessageNode;
  screenshotMode?: boolean;
}>();
const store = useLlmChatStore();
const { settings } = useChatSettings();
const agents = useAgentStore();
const { currentAgentId } = useLlmChatUiState();
const screenshotStrategy = inject<ComputedRef<CollapseStrategy> | null>(
  "screenshotCollapseStrategy",
  null
);
const agent = computed(() => {
  const id = props.message.metadata?.agentId ?? currentAgentId.value;
  return id ? agents.getAgentById(id) : undefined;
});
const display = computed(() => ({
  global: toolDisplayPreferences(settings.value.uiPreferences),
  agent: toolDisplayPreferences(agent.value),
}));
const bindings = computed(() => props.message.metadata?.assetBindings);
provide("currentAgent", agent);
const { libraries: assetLibraries } = provideAgentAssetContext(
  () => agent.value,
  () => agents.agents
);
provide("messageAssetBindings", bindings);
const { resources, preview, collectingId } = useMessageResources(props);
const resolveAsset = (source: string) =>
  processMessageAssetsSync(
    source,
    agent.value,
    bindings.value,
    assetLibraries.value
  );
const cards = computed(() =>
  nativeRecords(
    props.message,
    props.pairedToolResult,
    props.screenshotMode
      ? undefined
      : store.nativeToolPreviews.get(props.message.id)
  ).map((card) => {
    const { collapsed, showError } = resolveToolDisplay(display.value, {
      toolId: card.toolId,
      methodName: card.methodName,
      kind: "record",
      writing: card.streaming || card.pending,
      failed: card.tone === "warning" && !card.pending,
    });
    const strategy = props.screenshotMode && screenshotStrategy?.value;
    return {
      ...card,
      errorSummary: showError || !collapsed ? card.errorSummary : undefined,
      defaultCollapsed:
        strategy === "override-collapse" ||
        (strategy !== "override-expand" && collapsed),
    };
  })
);
</script>

<template>
  <NativeDailyNoteCard
    v-for="card in cards"
    :key="card.nodeId"
    v-bind="card"
    :screenshot-mode="screenshotMode"
    :resources="resources"
    :resolve-asset="resolveAsset"
  />
  <MessageFileDialog
    v-if="preview"
    :key="preview.path"
    :file="preview"
    @close="preview = undefined"
  />
  <CollectAssetDialog
    v-if="collectingId"
    :model-value="true"
    :asset-id="collectingId"
    @update:model-value="collectingId = ''"
  />
</template>
