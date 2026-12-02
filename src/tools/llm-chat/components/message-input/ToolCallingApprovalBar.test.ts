// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";

const fixture = vi.hoisted(() => ({
  listApprovals: vi.fn(),
  resolveApproval: vi.fn(),
  pendingRequests: [] as any[],
  approveByIds: vi.fn(),
  rejectByIds: vi.fn(),
  getAuditRecord: vi.fn(),
  windowType: "main",
  requestAction: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: fixture,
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
        CanvasCandidateDiff: {
          props: ["candidateId"],
          template: "<output>{{candidateId}}</output>",
        },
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
  fixture.listApprovals.mockReset().mockResolvedValue([]);
  fixture.windowType = "main";
  fixture.requestAction.mockResolvedValue(undefined);
  fixture.pendingRequests = [
    pending("local", "current"),
    pending("other", "other-session"),
    pending("external", "vcp-fixture", "external-id"),
  ];
});
describe("window tool approval commands", () => {
  it("counts down only the request with a deadline in a mixed batch", async () => {
    vi.useFakeTimers();
    try {
      fixture.pendingRequests[0].expiresAt = Date.now() + 5000;
      const view = open();
      expect(view.findAll('[role="timer"]')).toHaveLength(1);
      const timer = view.get(
        '[data-request-id="request-local"] [role="timer"]'
      );
      expect(timer.text()).toContain("5 秒");
      await vi.advanceTimersByTimeAsync(2000);
      expect(timer.text()).toContain("3 秒");
    } finally {
      vi.useRealTimers();
    }
  });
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

it("reviews a parallel canvas batch in the same bar and bulk settles only the displayed approvals", async () => {
  const row = (file: string, sessionId = "current") => ({
    id: "task-" + file,
    method: "write_canvas_file",
    owner: { sessionId },
    approval: {
      id: "approval-" + file,
      title: file,
      status: "pending",
      details: { type: "canvasFileEdit", candidateId: file },
    },
  });
  const files = ["index.html", "style.css", "order.js", "view.js"];
  fixture.listApprovals
    .mockResolvedValueOnce([
      ...files.map((f) => row(f)),
      row("foreign", "other-session"),
    ])
    .mockResolvedValue([row("later")]);
  const view = open();
  await flushPromises();
  expect(view.findAll('[data-testid="approval-request-item"]')).toHaveLength(6);
  await view
    .get('[data-request-id="approval-view.js"] button[aria-expanded]')
    .trigger("click");
  expect(view.get("output").text()).toBe("view.js");
  await view
    .findAll("button")
    .find((b) => b.text() === "全部允许")!
    .trigger("click");
  await flushPromises();
  expect(fixture.approveByIds).toHaveBeenCalledWith(["local", "external"]);
  expect(fixture.resolveApproval.mock.calls.map((c) => c[0])).toEqual(
    files.map((f) => ({
      taskId: "task-" + f,
      approvalId: "approval-" + f,
      decision: "approve",
    }))
  );
  expect(view.find('[data-request-id="approval-later"]').exists()).toBe(true);
});

it("exposes the resolved program and full script from a backend permission request", async () => {
  const details = {
    executable: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    shell: "pwsh",
    script: "Get-ChildItem\nWrite-Output '<check>'",
    cwd: "E:\\workspace",
    args: ["-NoProfile", "-Command", "Get-ChildItem\nWrite-Output '<check>'"],
  };
  fixture.listApprovals.mockResolvedValue([
    {
      id: "process-task",
      toolId: "process",
      method: "shell",
      owner: { sessionId: "current" },
      approval: {
        id: "process-approval",
        title: "运行本机 Shell 脚本",
        status: "pending",
        details,
      },
    },
  ]);
  const view = open();
  await flushPromises();
  const request = view.get('[data-request-id="process-approval"]');
  expect(request.get("summary code").text()).toBe(
    "Get-ChildItem Write-Output '<check>'"
  );
  expect(request.get(".command-content").text()).toBe(details.script);
  expect(request.findAll("dd code").map((row) => row.text())).toEqual([
    details.executable,
    details.shell,
    details.cwd,
  ]);
  expect(JSON.parse(request.get(".raw-details pre").text())).toEqual(details);
});

it("retains structured native arguments and complete nested values when reviewing a window request", () => {
  const nativeArgs = {
    target: { path: "reports/example.json" },
    entries: [1, 2],
  };
  fixture.pendingRequests[0].request.nativeArgs = nativeArgs;
  const view = open();
  const request = view.get('[data-request-id="request-local"]');
  expect(request.get("summary code").text()).toContain(
    JSON.stringify(nativeArgs.target)
  );
  expect(JSON.parse(request.get("pre").text())).toEqual(nativeArgs);
});
