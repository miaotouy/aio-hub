// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, reactive, ref, watch, type Ref } from "vue";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useChatInputManager } from "@/tools/llm-chat/composables/input/useChatInputManager";
import {
  backendSubAgentsClient,
  subAgentTasks,
} from "@/services/backend-sub-agents-client";
import type {
  SubAgentRpc,
  SubAgentTaskSnapshot,
} from "@/shared/runtime/sub-agents";

type Continue = SubAgentRpc["subAgents.continueConversation"];
interface Submission {
  command: Continue["params"];
  guidance: boolean;
  pending: boolean;
  error?: string;
}
// A pane can be closed or moved to PiP while the backend is admitting a turn.
const submissions = reactive(new Map<string, Submission>());
const receipts = reactive(new Map<string, Continue["result"]>());

export function useCompanionReply(
  child: Ref<string>,
  selected: Ref<SubAgentTaskSnapshot | null>
) {
  const input = useChatInputManager();
  const bus = useWindowSyncBus();
  const syncError = ref("");
  const submission = computed(() => submissions.get(child.value));
  const receipt = computed(() => receipts.get(child.value));
  watch(
    [receipt, selected],
    ([sent, task]) => {
      if (sent && sent.taskId === task?.taskId)
        receipts.delete(sent.childSessionId);
    },
    { immediate: true }
  );
  const guidanceSaved = ref(false);
  const draft = computed({
    get: () => input.companionDraft(child.value),
    set(text: string) {
      guidanceSaved.value = false;
      if (submission.value?.error) submissions.delete(child.value);
      save(child.value, text);
    },
  });
  // The main window owns storage. Detached views request only this child's text.
  async function sync(sessionId: string, text?: string, expected?: string) {
    if (bus.windowType === "main") return;
    try {
      const remote = await bus.requestAction<unknown, string>(
        "llm-chat-input:companion-draft",
        { sessionId, text, expected }
      );
      if (sessionId === child.value) syncError.value = "";
      return remote;
    } catch {
      if (sessionId === child.value)
        syncError.value = "草稿同步失败，请检查主窗口";
    }
  }
  function save(id: string, text: string, expected?: string) {
    input.setCompanionDraft(id, text);
    void sync(id, text, expected);
  }
  watch(
    child,
    async (id, _, cleanup) => {
      guidanceSaved.value = false;
      const initial = input.companionDraft(id);
      let stale = false;
      cleanup(() => {
        stale = true;
      });
      const saved = await sync(id);
      if (!stale && saved !== undefined && initial === input.companionDraft(id))
        input.setCompanionDraft(id, saved);
    },
    { immediate: true }
  );

  async function submit(guidance = false) {
    const task = selected.value;
    const id = child.value;
    const original = draft.value;
    const message = original.trim();
    if (
      !task ||
      task.childSessionId !== id ||
      !message ||
      submission.value?.pending
    )
      return;
    const previous = submission.value;
    const command =
      previous &&
      previous.guidance === guidance &&
      previous.command.message === message
        ? { ...previous.command }
        : {
            operationId: crypto.randomUUID(),
            taskId: task.taskId,
            childSessionId: id,
            conversationId: task.conversationId,
            message,
          };
    submissions.set(id, { command, guidance, pending: true });
    guidanceSaved.value = false;
    try {
      if (guidance) {
        const result = await backendSubAgentsClient.sendMessage({
          operationId: command.operationId,
          taskId: command.taskId,
          message,
        });
        if (!result.appended) throw new Error("补充要求未保存，请重试");
        if (id === child.value) guidanceSaved.value = true;
      } else {
        const accepted =
          await backendSubAgentsClient.continueConversation(command);
        receipts.set(id, accepted);
        void subAgentTasks.ensure(accepted.taskId).catch(() => {});
      }
      if (input.companionDraft(id) === original) save(id, "", original);
      submissions.delete(id);
    } catch (error) {
      submissions.set(id, {
        command,
        guidance,
        pending: false,
        error: error instanceof Error ? error.message : "发送失败，请重试",
      });
    }
  }
  return { draft, submit, submission, receipt, guidanceSaved, syncError };
}
