// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { textMessageParts } from "@/shared/chat/content";
import type { ExternalAgentTerminalStatus } from "@/shared/runtime/external-agents";
import ExternalAgentDispatchLink from "./ExternalAgentDispatchLink.vue";

const call = vi.hoisted(() => vi.fn());
vi.mock("@/services/backend-external-agents-client", () => ({
  callExternalAgent: call,
}));

function result(
  taskId: string,
  status?: ExternalAgentTerminalStatus
): ChatMessageNode {
  return {
    id: "external-result-" + taskId,
    parentId: null,
    childrenIds: [],
    role: "assistant",
    status: "complete",
    content: textMessageParts("Result text in another language"),
    metadata: {
      origin: { kind: "agent", channel: "sub_agent", taskId },
      externalTaskStatus: status,
    },
  };
}

it("keeps matching persisted terminal states while the background is disconnected", async () => {
  call.mockResolvedValueOnce({
    complete: "running",
    failed: "running",
    stopped: "running",
    legacy: "running",
    unrelated: "running",
  });
  call.mockRejectedValue(new Error("disconnected"));
  const receipts = ["complete", "failed", "stopped", "legacy", "unrelated"].map(
    (taskId) => ({
      taskId,
      linkId: "link",
      executor: "DSH",
      status: "running",
    })
  );
  const wrapper = mount(ExternalAgentDispatchLink, {
    props: { receipts },
    global: { stubs: { RouterLink: true } },
  });
  try {
    await flushPromises();
    expect(
      wrapper.findAll(".dispatch-status").map((row) => row.text())
    ).toEqual(receipts.map(() => "执行中"));
    await wrapper.setProps({
      resultNodes: {
        "external-result-complete": result("complete", "completed"),
        "external-result-failed": result("failed", "failed"),
        "external-result-stopped": result("stopped", "cancelled"),
        "external-result-legacy": result("legacy"),
        "external-result-unrelated": result("another", "completed"),
      },
    });
    const expected = ["已完成", "发送或执行失败", "已停止", "已结束", "执行中"];
    expect(
      wrapper.findAll(".dispatch-status").map((row) => row.text())
    ).toEqual(expected);
    const resultNodes = wrapper.props("resultNodes");
    wrapper.unmount();
    const reloaded = mount(ExternalAgentDispatchLink, {
      props: { receipts, resultNodes },
      global: { stubs: { RouterLink: true } },
    });
    try {
      await flushPromises();
      expect(
        reloaded.findAll(".dispatch-status").map((row) => row.text())
      ).toEqual(expected);
    } finally {
      reloaded.unmount();
    }
  } finally {
    if (wrapper.exists()) wrapper.unmount();
  }
});
