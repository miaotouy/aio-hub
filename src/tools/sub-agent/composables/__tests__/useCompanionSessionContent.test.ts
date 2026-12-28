// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { effectScope, reactive, ref } from "vue";
import { flushPromises } from "@vue/test-utils";
const ctx = vi.hoisted(() => ({
  store: null as any,
  unsubscribe: vi.fn(),
  tasks: new Map(
    [
      ["old-task", "child-a"],
      ["new-task", "child-a"],
      ["other-task", "child-b"],
    ].map(([taskId, childSessionId]) => [
      taskId,
      {
        taskId,
        childSessionId,
        generationId: taskId,
        seq: 1,
        state: "completed",
      },
    ])
  ),
}));
vi.mock("@/tools/llm-chat/stores/llmChatStore", () => ({
  useLlmChatStore: () => ctx.store,
}));
vi.mock("@/services/backend-sub-agents-client", () => ({
  backendSubAgentsClient: {
    get: async (id: string, includeRequest?: boolean) => ({
      ...ctx.tasks.get(id),
      ...(includeRequest ? { request: `要求：${id}` } : {}),
    }),
  },
  subAgentTasks: {
    getSnapshot: (id: string) => ctx.tasks.get(id),
    subscribe: () => ctx.unsubscribe,
  },
}));
vi.mock("@/services/backend-chat-generation-client", () => ({
  backendChatGenerationClient: {
    list: async (sessionId: string) =>
      sessionId === "child-a"
        ? [
            { id: "old-task", nodeIds: ["old"] },
            { id: "new-task", nodeIds: ["new"] },
          ]
        : [{ id: "other-task", nodeIds: ["other"] }],
  },
}));
import { useCompanionSessionContent } from "../useCompanionSessionContent";
it("多个内容实例独立观察，指定任务定位到对应生成，关闭释放订阅且主会话保持选中", async () => {
  const nodes = reactive({
    old: { id: "old", parentId: null, role: "assistant", content: "旧任务" },
    new: { id: "new", parentId: null, role: "assistant", content: "新任务" },
    other: {
      id: "other",
      parentId: null,
      role: "assistant",
      content: "另一个子会话",
    },
  });
  const selection = ref("parent");
  ctx.store = {
    get currentSessionId() {
      return selection.value;
    },
    set currentSessionId(value: string) {
      selection.value = value;
    },
    getSessionIndexById: (id: string) => ({ id }),
    getSessionDetailById: (id: string) => ({ id, nodes }),
    getActivePathBySessionId: () => [nodes.new],
    refreshObservedSession: vi.fn(async () => ({ nodes })),
  };
  const context = ref({ childSessionId: "child-a", taskId: "old-task" });
  const a = effectScope(),
    b = effectScope();
  const first = a.run(() => useCompanionSessionContent(context))!;
  const second = b.run(() =>
    useCompanionSessionContent(() => ({
      childSessionId: "child-b",
      taskId: "other-task",
    }))
  )!;
  await flushPromises();
  expect(first.messages.value.map((item) => item.id)).toEqual(["old"]);
  expect(second.messages.value.map((item) => item.id)).toEqual(["other"]);
  expect(first.taskRequest.value).toBe("要求：old-task");
  nodes.old.content = "更新的旧任务";
  expect(first.result.value).toEqual({
    kind: "available",
    text: "更新的旧任务",
    nodeId: "old",
  });
  context.value.taskId = "new-task";
  await flushPromises();
  expect(first.messages.value.map((item) => item.id)).toEqual(["new"]);
  expect(first.taskRequest.value).toBe("要求：new-task");
  expect(first.result.value).toEqual({
    kind: "available",
    text: "新任务",
    nodeId: "new",
  });
  expect(second.taskRequest.value).toBe("要求：other-task");
  a.stop();
  b.stop();
  expect(ctx.unsubscribe).toHaveBeenCalledTimes(2);
  expect(selection.value).toBe("parent");
});
