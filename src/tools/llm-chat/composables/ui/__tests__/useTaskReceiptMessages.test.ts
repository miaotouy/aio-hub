// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { effectScope, nextTick, shallowRef } from "vue";
import { expect, it, vi } from "vitest";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { useTaskReceiptMessages } from "../useTaskReceiptMessages";

const tasks = vi.hoisted(() => ({ getSnapshot: vi.fn(), subscribe: vi.fn() }));
vi.mock("@/services/backend-sub-agents-client", () => ({
  subAgentTasks: tasks,
}));

function receipt(taskId: string): ChatMessageNode {
  return {
    id: `sub-result-${taskId}`,
    role: "system",
    parentId: "dispatch",
    childrenIds: [],
    content: [],
    status: "complete",
    metadata: { origin: { kind: "system", channel: "system_event", taskId } },
  };
}
function call(taskId: string) {
  return {
    requestId: "same",
    toolName: "ask",
    status: "success" as const,
    resultMetadata: { backgroundTask: { taskId, childSessionId: "child" } },
  };
}

it("merges only delivered tasks with a matching terminal card on this path", async () => {
  const dispatch: ChatMessageNode = {
    id: "dispatch",
    role: "tool",
    parentId: null,
    childrenIds: [],
    status: "complete",
    content: [],
    metadata: { toolCalls: [call("a"), call("b"), call("c")] },
  };
  const a = receipt("a"),
    b = receipt("b"),
    c = receipt("c"),
    other = receipt("other");
  const manual = { ...a, id: "manual", role: "user" as const };
  const messages = [dispatch, a, b, c, other, manual];
  const path = shallowRef(messages);
  const scope = effectScope();
  let refresh!: () => void;
  tasks.subscribe.mockImplementation((listener) => {
    refresh = listener;
    return () => {};
  });
  tasks.getSnapshot.mockImplementation((taskId) =>
    taskId === "b"
      ? undefined
      : {
          taskId,
          childSessionId: taskId === "c" ? "different" : "child",
          state: "running",
        }
  );
  const visible = scope.run(() => useTaskReceiptMessages(() => path.value))!;
  try {
    expect(visible.value).toEqual(messages);
    tasks.getSnapshot.mockImplementation((taskId) =>
      taskId === "b"
        ? undefined
        : {
            taskId,
            childSessionId: taskId === "c" ? "different" : "child",
            state: "completed",
          }
    );
    refresh();
    expect(visible.value).toEqual([dispatch, b, c, other, manual]);
    expect(path.value).toEqual([dispatch, a, b, c, other, manual]);
    path.value = [a];
    await nextTick();
    expect(visible.value).toEqual([a]);
  } finally {
    scope.stop();
  }
});

it("uses a self-contained historical card but keeps a receipt for a stale queued snapshot", () => {
  const legacy = call("a");
  const snapshot = Object.assign(legacy.resultMetadata.backgroundTask, {
    state: "queued",
    callerAgent: { kind: "agent" },
    targetAgent: { kind: "agent" },
  });
  const dispatch: ChatMessageNode = {
    id: "dispatch",
    role: "tool",
    parentId: null,
    childrenIds: [],
    status: "complete",
    content: [],
    metadata: { toolCall: legacy },
  };
  const messages = [dispatch, receipt("a")];
  const scope = effectScope();
  tasks.getSnapshot.mockReturnValue(undefined);
  tasks.subscribe.mockReturnValue(() => {});
  try {
    expect(
      scope.run(() => useTaskReceiptMessages(() => messages))!.value
    ).toEqual(messages);
    snapshot.state = "failed";
    expect(
      scope.run(() => useTaskReceiptMessages(() => messages))!.value
    ).toEqual([dispatch]);
  } finally {
    scope.stop();
  }
});
