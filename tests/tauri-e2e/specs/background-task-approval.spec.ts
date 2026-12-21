import { $, browser } from "@wdio/globals";
import {
  click,
  selectAgentAndNewSession,
  sendMarker,
  waitForToolCard,
} from "../support/chat-actions";

const runnerLane = process.env.AIO_E2E_LANE || "deterministic-mock";
const describeDeterministic =
  runnerLane === "deterministic-mock" ? describe : describe.skip;

const AGENT_ID = "e2e-bg-parent";
const DISPATCH_TOOL_NAME = "sub-agent_ask";

interface MockRequest {
  type?: string;
  marker?: string | null;
  verdict?: string;
  status?: number;
}

async function readMockRequests(): Promise<MockRequest[]> {
  const baseUrl = process.env.AIO_E2E_MOCK_BASE_URL;
  if (!baseUrl) throw new Error("AIO_E2E_MOCK_BASE_URL was not provided");
  const response = await fetch(`${baseUrl}/__requests`);
  if (!response.ok) {
    throw new Error(`Mock request log returned ${response.status}`);
  }
  const body = (await response.json()) as { requests?: MockRequest[] };
  return body.requests ?? [];
}

async function decisionRequestsFor(marker: string): Promise<MockRequest[]> {
  const requests = await readMockRequests();
  return requests.filter(
    (request) => request.type === "systemone" && request.marker === marker
  );
}

async function waitForChildResult() {
  await browser.waitUntil(
    () =>
      browser.execute(() =>
        document.body.innerText.includes("E2E JEV 工具执行完成")
      ),
    {
      timeout: 20000,
      timeoutMsg: "父会话未收到子任务返回的结果",
    }
  );
}

describeDeterministic("Background task approval", () => {
  it("escalates a sub-agent approval into the task center and resumes on approve", async () => {
    await selectAgentAndNewSession(AGENT_ID);
    await sendMarker("[e2e:bg:escalate]");

    await waitForToolCard(DISPATCH_TOOL_NAME, "success");

    await click('[data-testid="task-center-capsule"]');
    await click(
      '[data-testid="background-task-row"]:has([data-task-state="awaiting_approval"])'
    );
    await $(
      '[data-testid="task-detail-state"][data-task-state="awaiting_approval"]'
    ).waitForDisplayed();
    await click('[data-testid="task-approval-approve"]');

    await $(
      '[data-testid="task-detail-state"][data-task-state="completed"]'
    ).waitForDisplayed({ timeout: 20000 });
    await $('[data-testid="task-approval-record"]').waitForDisplayed();
    await click(
      '.base-dialog-container:has(.task-center-content) button[aria-label="关闭"]'
    );
    await waitForChildResult();

    const decisions = await decisionRequestsFor("escalate");
    if (decisions.length !== 1) {
      throw new Error(
        `Expected exactly one escalate decision request, got ${decisions.length}`
      );
    }
  });

  it("auto-approves a low-risk sub-agent call without opening approval UI", async () => {
    await selectAgentAndNewSession(AGENT_ID);
    await sendMarker("[e2e:bg:approve]");

    await waitForToolCard(DISPATCH_TOOL_NAME, "success");

    // JEV 自动放行：不出现审批条，子任务直接完成并回报父会话。
    await waitForChildResult();

    if (
      await browser.execute(
        () => !!document.querySelector('[data-testid="tool-approval-bar"]')
      )
    ) {
      throw new Error(
        "Auto-approved sub-agent request must not open the approval bar"
      );
    }

    const decisions = await decisionRequestsFor("approve");
    if (decisions.length !== 1 || decisions[0].verdict !== "approve") {
      throw new Error("Expected exactly one approve decision request");
    }
  });
});
