// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { effectScope, reactive, ref } from "vue";
import { flushPromises } from "@vue/test-utils";
const ctx = vi.hoisted(() => ({
  store: null as any,
  unsubscribe: vi.fn(),
  callbacks: [] as (() => void)[],
}));
vi.mock("@/tools/llm-chat/stores/llmChatStore", () => ({
  useLlmChatStore: () => ctx.store,
}));
vi.mock("@/services/backend-sub-agents-client", () => ({
  subAgentTasks: {
    getSnapshot: (id: string) => ({ generationId: id, seq: 1 }),
    subscribe: (callback: () => void) => {
      ctx.callbacks.push(callback);
      return ctx.unsubscribe;
    },
  },
}));
vi.mock("@/services/backend-chat-generation-client", () => ({
  backendChatGenerationClient: {
    list: async () => [
      { id: "old-task", nodeIds: ["old"] },
      { id: "new-task", nodeIds: ["new"] },
    ],
  },
}));
import { useCompanionSessionContent } from "../useCompanionSessionContent";
it("多个内容实例独立观察，指定任务定位到对应生成，关闭释放订阅且主会话保持选中", async () => {
  const nodes = reactive({
    old: { id: "old", parentId: null, content: "旧任务" },
    new: { id: "new", parentId: null, content: "新任务" },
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
      taskId: "new-task",
    }))
  )!;
  await flushPromises();
  expect(first.messages.value.map((item) => item.id)).toEqual(["old"]);
  expect(second.messages.value.map((item) => item.id)).toEqual(["new"]);
  nodes.old.content = "更新的旧任务";
  expect(first.messages.value[0].content).toBe("更新的旧任务");
  context.value.taskId = "new-task";
  await flushPromises();
  expect(first.messages.value.map((item) => item.id)).toEqual(["new"]);
  a.stop();
  b.stop();
  expect(ctx.unsubscribe).toHaveBeenCalledTimes(2);
  expect(selection.value).toBe("parent");
});
