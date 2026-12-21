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

const AGENT_ID = "e2e-decision-agent";
const TOOL_NAME = "agent-manager_list_agents";
const FORCE_TOOL_NAME = "agent-manager_create_agent";

async function navigateTo(path: string): Promise<void> {
  await browser.execute((targetPath) => {
    window.history.pushState({}, "", targetPath);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);
}

/** 等待应用外壳挂载，避免首个用例在冷启动期丢失早期导航。 */
async function waitForAppShell(): Promise<void> {
  const expected = new URL(
    process.env.AIO_E2E_FRONTEND_URL || "http://localhost:1420/"
  );
  await browser.waitUntil(
    async () => {
      for (const handle of await browser.getWindowHandles()) {
        await browser.switchToWindow(handle);
        const url = new URL(await browser.getUrl());
        if (
          !["localhost", "127.0.0.1"].includes(url.hostname) ||
          url.port !== expected.port ||
          !["/", "/llm-chat", "/settings"].includes(url.pathname)
        )
          continue;
        if (
          await browser.execute(() => {
            const app = document.getElementById("app");
            return (
              !!app &&
              app.children.length > 0 &&
              !!document.querySelector(".main-layout-wrapper")
            );
          })
        )
          return true;
      }
      return false;
    },
    { timeout: 90_000, timeoutMsg: "Main app window did not mount" }
  );
}

interface MockRequest {
  type?: string;
  marker?: string | null;
  verdict?: string;
  risk?: number;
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

const approvalBar = () => $('[data-testid="tool-approval-bar"]');
const waitForApprovalClose = () =>
  browser.waitUntil(() =>
    browser.execute(
      () => !document.querySelector('[data-testid="tool-approval-bar"]')
    )
  );
const jevBadge = () => $('[data-testid="approval-jev-badge"]');

describeDeterministic("JEV decision arbitration", () => {
  it("auto-approves a low-risk gray-zone tool call (Jev 自动放行)", async () => {
    await selectAgentAndNewSession(AGENT_ID);
    await sendMarker("[e2e:jev:approve]");

    await waitForToolCard(TOOL_NAME, "success", "jev-approve");
    if (
      await browser.execute(
        () => !!document.querySelector('[data-testid="tool-approval-bar"]')
      )
    ) {
      throw new Error("Auto-approved request must not open the approval bar");
    }

    const decisions = await decisionRequestsFor("approve");
    if (decisions.length !== 1 || decisions[0].verdict !== "approve") {
      throw new Error("Expected exactly one approve decision request");
    }
  });

  it("blocks a high-risk tool call (Jev 风险拦截)", async () => {
    await selectAgentAndNewSession(AGENT_ID);
    await sendMarker("[e2e:jev:deny]");

    await waitForToolCard(TOOL_NAME, "error", "jev-deny");
    if (
      await browser.execute(
        () => !!document.querySelector('[data-testid="tool-approval-bar"]')
      )
    ) {
      throw new Error("Denied request must not open the approval bar");
    }
  });

  it("escalates a contradictory decision to manual approval", async () => {
    await selectAgentAndNewSession(AGENT_ID);
    await sendMarker("[e2e:jev:contradiction]");

    await waitForToolCard(TOOL_NAME);
    const bar = await approvalBar();
    await bar.waitForDisplayed({ timeout: 60_000 });

    const badge = await jevBadge();
    await badge.waitForDisplayed({ timeout: 20_000 });
    if ((await badge.getAttribute("data-jev-action")) !== "escalate") {
      throw new Error("Escalated request badge is not an escalate action");
    }
    if ((await badge.getAttribute("data-jev-degraded")) === "true") {
      throw new Error("Contradiction escalate must not be a channel degrade");
    }

    await click('[data-testid="approval-allow"]');
    await waitForApprovalClose();
    await waitForToolCard(TOOL_NAME, "success", "manual");
  });

  it("skips arbitration for static danger features and asks for manual approval", async () => {
    await selectAgentAndNewSession(AGENT_ID);
    await sendMarker("[e2e:jev:danger]");

    await waitForToolCard(TOOL_NAME);
    const bar = await approvalBar();
    await bar.waitForDisplayed({ timeout: 60_000 });

    if (
      await browser.execute(
        () => !!document.querySelector('[data-testid="approval-jev-badge"]')
      )
    ) {
      throw new Error("Danger skip must not attach a Jev arbitration badge");
    }
    if ((await decisionRequestsFor("danger")).length !== 0) {
      throw new Error(
        "Danger features must not consume the decision model channel"
      );
    }

    await click('[data-testid="approval-reject"]');
    await waitForApprovalClose();
  });

  it("fails closed to a degraded manual approval when the channel errors", async () => {
    await selectAgentAndNewSession(AGENT_ID);
    await sendMarker("[e2e:jev:fail]");

    await waitForToolCard(TOOL_NAME);
    const bar = await approvalBar();
    await bar.waitForDisplayed({ timeout: 60_000 });

    const badge = await jevBadge();
    await badge.waitForDisplayed({ timeout: 20_000 });
    if ((await badge.getAttribute("data-jev-degraded")) !== "true") {
      throw new Error("Channel error was not marked as a fail-closed degrade");
    }

    await click('[data-testid="approval-reject"]');
    await waitForApprovalClose();
  });

  it("skips arbitration for gray-zone force-approval without touching the channel", async () => {
    await selectAgentAndNewSession(AGENT_ID);
    await sendMarker("[e2e:jev:force]");

    await waitForToolCard(FORCE_TOOL_NAME);
    const bar = await approvalBar();
    await bar.waitForDisplayed({ timeout: 60_000 });

    if (
      await browser.execute(
        () => !!document.querySelector('[data-testid="approval-jev-badge"]')
      )
    ) {
      throw new Error(
        "Gray-zone force approval must not attach a Jev arbitration badge"
      );
    }
    if ((await decisionRequestsFor("force")).length !== 0) {
      throw new Error(
        "Gray-zone force approval must not consume the decision channel"
      );
    }

    await click('[data-testid="approval-reject"]');
    await waitForApprovalClose();
  });

  it("selects a normal LLM in Agent settings, verifies auto-approval and resumes after manual review", async () => {
    await waitForAppShell();
    await navigateTo("/agent-manager");
    await click(
      `[data-testid="agent-manager-card"][data-agent-id="${AGENT_ID}"] [data-testid="agent-manager-edit"]`
    );
    await click('[data-workspace-id="abilities"]');
    await click('[data-section-id="abilities.execution"]');
    await click('[data-testid="open-approval-settings"]');
    await click('[data-testid="approval-engine-llm"]');
    await click(
      '[data-testid="decision-channel-selector"] .el-select__wrapper'
    );
    await click(
      '.approval-model-selector-popper [data-testid="llm-model-option"][data-model-combo="e2e-openai-mock:e2e-chat"]'
    );
    await click('[data-testid="decision-channel-save"]');
    await $(
      '[data-testid="decision-channel-save"]:not(.is-loading)'
    ).waitForDisplayed();
    await browser.saveScreenshot(
      process.env.AIO_E2E_ARTIFACT_DIR + "/llm-approval-settings.png"
    );

    await click(
      '[role="dialog"][aria-label="审批模型设置"] button[aria-label="关闭"]'
    );
    await click('[data-testid="agent-editor-cancel"]');
    await $('[data-testid="agent-editor"]').waitForDisplayed({ reverse: true });
    await selectAgentAndNewSession(AGENT_ID);
    await sendMarker("[e2e:jev:llm-approve]");
    await waitForToolCard(TOOL_NAME, "success", "llm-approve");
    const reviews = (await readMockRequests()).filter(
      (request) =>
        request.type === "llm-approval" && request.marker === "llm-approve"
    );
    if (reviews.length !== 1)
      throw new Error("Expected one ordinary LLM approval request");
    if (
      await browser.execute(
        () => !!document.querySelector('[data-testid="tool-approval-bar"]')
      )
    )
      throw new Error("Auto-approved LLM request opened manual approval");

    // 同一审批模型下继续测试转人工，避免依赖前一个用例留下的全局设置。
    await selectAgentAndNewSession(AGENT_ID);
    await sendMarker("[e2e:jev:llm-escalate]");
    await waitForToolCard(TOOL_NAME);
    await approvalBar().waitForDisplayed({ timeout: 60_000 });
    await $('[data-testid="approval-llm-badge"]').waitForDisplayed();
    await click(".arbiter-detail-toggle");
    await browser.saveScreenshot(
      process.env.AIO_E2E_ARTIFACT_DIR + "/llm-approval-escalation.png"
    );
    await click('[data-testid="approval-allow"]');
    await waitForApprovalClose();
    await waitForToolCard(TOOL_NAME, "success", "manual");
  });
});
