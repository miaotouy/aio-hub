// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";

const fixture = vi.hoisted(() => ({
  pendingRequests: [] as any[],
  approveByIds: vi.fn(),
  rejectByIds: vi.fn(),
  getAuditRecord: vi.fn(),
  windowType: "main",
  requestAction: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../../stores/toolCallingStore", () => ({
  useToolCallingStore: () => fixture,
}));
vi.mock("../../stores/llmChatStore", () => ({
  useLlmChatStore: () => ({
    currentSessionId: "current",
    currentSessionDetail: null,
  }),
}));
vi.mock("@/composables/useWindowSyncBus", () => ({
  useWindowSyncBus: () => fixture,
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: fixture.error }),
}));
vi.mock("@/services/decision-arbiter", () => ({
  describeArbitration: () => null,
}));
import ToolCallingApprovalBar from "./ToolCallingApprovalBar.vue";

let wrapper: VueWrapper | undefined;
function open() {
  wrapper = mount(ToolCallingApprovalBar, {
    global: {
      stubs: {
        ElButton: { template: '<button><slot/><slot name="icon"/></button>' },
        ElButtonGroup: { template: "<div><slot/></div>" },
        ElTooltip: { template: "<div><slot/></div>" },
      },
    },
  });
  return wrapper;
}
function pending(id: string, sessionId: string, externalId?: string) {
  return {
    id,
    sessionId,
    externalId,
    createdAt: Date.now(),
    expiresAt: null,
    request: {
      requestId: `request-${id}`,
      toolId: "json-formatter",
      methodName: "formatJson",
      toolName: "JSON",
      args: { text: "{}" },
      rawBlock: "",
    },
  };
}
afterEach(() => wrapper?.unmount());
beforeEach(() => {
  vi.clearAllMocks();
  fixture.windowType = "main";
  fixture.requestAction.mockResolvedValue(undefined);
  fixture.pendingRequests = [
    pending("local", "current"),
    pending("other", "other-session"),
    pending("external", "vcp-fixture", "external-id"),
  ];
});
describe("window tool approval commands", () => {
  it.each(["main", "detached-tool"])(
    "%s settles individual and visible bulk requests through its window owner",
    async (windowType) => {
      fixture.windowType = windowType;
      const view = open();
      await view
        .get('[data-request-id="request-local"] [data-testid="approval-allow"]')
        .trigger("click");
      expect(fixture.approveByIds).toHaveBeenLastCalledWith(["local"]);
      await view
        .get(
          '[data-request-id="request-external"] [data-testid="approval-reject"]'
        )
        .trigger("click");
      expect(fixture.rejectByIds).toHaveBeenLastCalledWith(["external"]);
      const buttons = view.findAll("button");
      await buttons
        .find((button) => button.text().includes("全部允许"))!
        .trigger("click");
      expect(fixture.approveByIds).toHaveBeenLastCalledWith([
        "local",
        "external",
      ]);
      await buttons
        .find((button) => button.text().includes("全部拒绝"))!
        .trigger("click");
      expect(fixture.rejectByIds).toHaveBeenLastCalledWith([
        "local",
        "external",
      ]);
    }
  );
  it("a detached component forwards visible request identities to the owning window", async () => {
    fixture.windowType = "detached-component";
    const view = open();
    await view
      .get(
        '[data-request-id="request-external"] [data-testid="approval-allow"]'
      )
      .trigger("click");
    expect(fixture.requestAction).toHaveBeenLastCalledWith(
      "llm-chat:approve-tool-calls-by-ids",
      { ids: ["external"] }
    );
    await view
      .findAll("button")
      .find((button) => button.text().includes("全部拒绝"))!
      .trigger("click");
    expect(fixture.requestAction).toHaveBeenLastCalledWith(
      "llm-chat:reject-tool-calls-by-ids",
      { ids: ["local", "external"] }
    );
  });
  it("failed owner communication reports the action failure so the pending request can be retried", async () => {
    fixture.windowType = "detached-component";
    const error = Error("Owner disconnected");
    fixture.requestAction.mockRejectedValueOnce(error);
    const view = open();
    await view
      .get('[data-request-id="request-local"] [data-testid="approval-reject"]')
      .trigger("click");
    await flushPromises();
    expect(fixture.error).toHaveBeenCalledWith(error, expect.any(String));
    expect(view.findAll('[data-testid="approval-request-item"]')).toHaveLength(
      2
    );
  });
});
