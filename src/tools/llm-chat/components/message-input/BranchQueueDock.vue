<script setup lang="ts">
import { computed, ref } from "vue";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { backendChatGenerationClient as client } from "@/services/backend-chat-generation-client";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useChatInputManager } from "../../composables/input/useChatInputManager";
import { getMessageText } from "@/shared/chat/content";
import BranchQueuePanel from "./BranchQueuePanel.vue";
import type { QueuePanelAction } from "./chatPanelTypes";
import type { ChatInputDraft } from "../../composables/input/useChatInputManager";

const chat = useLlmChatStore();
const errors = createModuleErrorHandler("llm-chat/branch-queue");
const busy = ref(false);
const input = useChatInputManager();
const runs = computed(() => {
  const detail = chat.currentSessionDetail;
  if (!detail) return [];
  const leaf = detail.activeLeafId;
  return [...chat.branchQueue.values()].filter(
    (r) =>
      r.sessionId === detail.id &&
      (r.branchAnchorId === (chat.queueBranchOf.get(leaf) ?? leaf) ||
        r.pendingBranch?.targetId === leaf)
  );
});
async function act(id: string, action: QueuePanelAction, inputId?: string) {
  if (busy.value) return;
  busy.value = true;
  try {
    const queued = chat.branchQueue.get(id);
    const entry = queued?.pendingBranch?.entries.find(
      (entry) => entry.user.id === inputId
    );
    let restored: Partial<ChatInputDraft> | undefined;
    if (action === "restore") {
      if (!entry || !queued) return;
      await input.ready;
      restored = JSON.parse(
        JSON.stringify({
          text: entry.input?.text ?? getMessageText(entry.user),
          attachments: entry.user.attachments ?? [],
          virtualAttachments:
            entry.input?.virtualAttachments ??
            entry.user.virtualAttachments ??
            [],
          knowledgeReference:
            entry.input?.knowledgeReference ?? entry.user.knowledgeReference,
          sessionMentions:
            entry.input?.sessionMentions ?? entry.user.metadata?.sessionMentions,
          temporaryModel: {
            profileId: queued.binding.profileId,
            modelId: queued.binding.modelId,
          },
        })
      );
    }
    if (action === "start") await client.start(id);
    else {
      const run = await client.updateQueue({
        id,
        action: action === "restore" ? "remove" : action,
        ...(inputId ? { inputId } : {}),
      });
      const shown = chat.branchQueue.get(id);
      if (shown && shown.revision <= run.revision) {
        if (run.pendingBranch) chat.branchQueue.set(id, run);
        else chat.branchQueue.delete(id);
      }
      if (restored && queued) {
        input.mergeDraft(queued.sessionId, restored);
        if (input.activeSessionId.value === queued.sessionId)
          input.requestEditorFocus();
      }
    }
  } catch (error) {
    errors.handle(error, {
      showToUser: true,
      userMessage: "队列操作失败，请查看当前状态",
    });
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <BranchQueuePanel :runs="runs" :busy="busy" @action="act" />
</template>
