// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { effectScope, reactive, ref, shallowRef } from "vue";
import { expect, it, vi } from "vitest";
import type { SubAgentTaskSnapshot } from "@/shared/runtime/sub-agents";
import { useCompanionReply } from "../useCompanionReply";

const api = vi.hoisted(() => ({
  continueConversation: vi.fn(),
  sendMessage: vi.fn(),
}));
vi.mock("@/services/backend-sub-agents-client", () => ({
  backendSubAgentsClient: api,
  subAgentTasks: { ensure: vi.fn(async () => {}) },
}));
vi.mock("@/composables/useWindowSyncBus", () => ({
  useWindowSyncBus: () => ({ windowType: "main" }),
}));
vi.mock("@/tools/llm-chat/composables/input/useChatInputManager", () => ({
  useChatInputManager: () => {
    const text = reactive(new Map<string, string>());
    return {
      companionDraft: (id: string) => text.get(id) ?? "",
      setCompanionDraft: (id: string, value: string) => text.set(id, value),
    };
  },
}));
function task(childSessionId: string, taskId: string) {
  return {
    childSessionId,
    taskId,
    conversationId: `conversation-${childSessionId}`,
  } as SubAgentTaskSnapshot;
}
it("keeps the original turn on uncertain retries and only clears its own accepted draft", async () => {
  const child = ref("a");
  const selected = shallowRef(task("a", "old"));
  const scope = effectScope();
  const reply = scope.run(() => useCompanionReply(child, selected))!;
  try {
    api.continueConversation.mockRejectedValueOnce(new Error("timeout"));
    reply.draft.value = "按最新进展继续";
    await reply.submit();
    expect(reply.draft.value).toBe("按最新进展继续");
    selected.value = task("a", "new");
    let accept!: () => void;
    api.continueConversation.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = () => resolve({ ...task("a", "accepted"), queued: true });
        })
    );
    const pending = reply.submit();
    await reply.submit();
    expect(api.continueConversation).toHaveBeenCalledTimes(2);
    expect(api.continueConversation.mock.calls[1][0]).toEqual(
      api.continueConversation.mock.calls[0][0]
    );
    expect(api.continueConversation.mock.calls[1][0]).toMatchObject({
      taskId: "old",
      childSessionId: "a",
      conversationId: "conversation-a",
    });
    child.value = "b";
    selected.value = task("b", "another");
    reply.draft.value = "另一项工作";
    accept();
    await pending;
    expect(reply.draft.value).toBe("另一项工作");
    expect(reply.receipt.value).toBeUndefined();
    child.value = "a";
    selected.value = task("a", "new");
    expect(reply.draft.value).toBe("");
    expect(reply.receipt.value).toMatchObject({
      taskId: "accepted",
      queued: true,
    });
    reply.draft.value = "下轮补充";
    api.sendMessage.mockResolvedValueOnce({ appended: true });
    await reply.submit(true);
    expect(api.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "new", message: "下轮补充" })
    );
    expect(api.continueConversation).toHaveBeenCalledTimes(2);
  } finally {
    scope.stop();
  }
});
