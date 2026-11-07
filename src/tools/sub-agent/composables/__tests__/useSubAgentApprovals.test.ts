// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { flushPromises } from "@vue/test-utils";
import type { SubAgentApproval } from "@/shared/runtime/sub-agents";
const client = vi.hoisted(() => ({
  approvals: vi.fn(),
  resolveApproval: vi.fn(),
}));
vi.mock("@/services/backend-sub-agents-client", () => ({
  backendSubAgentsClient: client,
}));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: client,
}));
import { useSubAgentApprovals } from "../useSubAgentApprovals";
const item = (
  id: string,
  status: SubAgentApproval["approval"]["status"] = "pending"
): SubAgentApproval => ({
  taskId: "tool-" + id,
  approval: {
    id,
    status,
    title: "确认操作",
    details: { path: "chosen" },
    requestedAt: 1,
    phase: "manual",
  },
});
const scopes: ReturnType<typeof effectScope>[] = [];
afterEach(() => {
  scopes.splice(0).forEach((scope) => scope.stop());
  vi.resetAllMocks();
});
it("ignores a late response from the previously selected task", async () => {
  let finish!: (value: SubAgentApproval[]) => void;
  client.approvals
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockResolvedValueOnce([item("b")]);
  const selected = ref<string | undefined>("child-a"),
    scope = effectScope();
  scopes.push(scope);
  const view = scope.run(() => useSubAgentApprovals(selected))!;
  selected.value = "child-b";
  await nextTick();
  await flushPromises();
  finish([item("a")]);
  await flushPromises();
  expect(view.approvals.value.map((entry) => entry.approval.id)).toEqual(["b"]);
  expect(client.approvals.mock.calls.map((call) => call[0])).toEqual([
    "child-a",
    "child-b",
  ]);
});
it("routes decisions to the actual tool task and reconciles a decision made by another window", async () => {
  client.approvals
    .mockResolvedValueOnce([item("a")])
    .mockResolvedValueOnce([item("a", "approved")]);
  client.resolveApproval.mockRejectedValueOnce(
    new Error("审批已由其他窗口处理，请查看最新结果")
  );
  const scope = effectScope();
  scopes.push(scope);
  const view = scope.run(() => useSubAgentApprovals(ref("subtask")))!;
  await flushPromises();
  await view.resolve(view.approvals.value[0], "approve");
  expect(client.resolveApproval).toHaveBeenCalledWith({
    taskId: "tool-a",
    approvalId: "a",
    decision: "approve",
  });
  expect(view.approvals.value[0].approval.status).toBe("approved");
  expect(view.busy.value.size).toBe(0);
  expect(view.error.value).toContain("其他窗口处理");
});
it("keeps imported audit history visible and prefers current backend settlement for the same request", async () => {
  client.approvals.mockResolvedValue([
    item("new", "approved"),
    item("pending"),
  ]);
  const saved = ref([
    {
      requestId: "old",
      toolId: "file",
      methodName: "write",
      toolName: "Saved write",
      decision: "rejected" as const,
      origin: "manual" as const,
      at: "1970-01-01T00:00:00.000Z",
    },
    {
      requestId: "new",
      toolId: "file",
      methodName: "read",
      toolName: "Saved read",
      decision: "rejected" as const,
      origin: "manual" as const,
      at: "1970-01-01T00:00:00.000Z",
    },
  ]);
  const scope = effectScope();
  scopes.push(scope);
  const view = scope.run(() => useSubAgentApprovals(ref("imported"), saved))!;
  await flushPromises();
  expect(
    view.history.value.map((record) => [record.requestId, record.decision])
  ).toEqual([
    ["new", "approved"],
    ["old", "rejected"],
  ]);
  client.approvals.mockResolvedValue([]);
  await view.refresh();
  expect(view.history.value).toEqual(saved.value);
});
