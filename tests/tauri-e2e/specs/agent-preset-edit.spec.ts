// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { browser } from "@wdio/globals";
import { RECALL_WORKFLOW_IDS } from "../fixtures/recall-workflow";

const edit = '[aria-label="编辑消息：Recall context"]';
const filter = ".base-dialog-container .model-match-config";
const toggle = `${filter} .el-switch__core`;
const rules = `${filter} textarea`;

async function click(selector: string) {
  await browser.waitUntil(
    () =>
      browser.execute((css) => {
        const control = document.querySelector<HTMLElement>(css);
        if (!control?.offsetWidth || control.matches(":disabled")) return false;
        control.click();
        return true;
      }, selector),
    { timeoutMsg: `控件未就绪：${selector}` }
  );
}

async function openPresets() {
  await browser.waitUntil(
    () =>
      browser.execute(() => !!document.querySelector(".main-layout-wrapper")),
    { timeout: 60000 }
  );
  await browser.execute(() => {
    window.history.pushState({}, "", "/llm-chat");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await browser.waitUntil(
    () =>
      browser.execute(() => {
        const agents = [
          ...document.querySelectorAll<HTMLButtonElement>('button[role="tab"]'),
        ].find((button) => button.innerText.trim() === "智能体");
        if (!agents) return false;
        agents.click();
        return true;
      }),
    { timeout: 30000 }
  );
  await click(
    `[data-testid="chat-agent-item"][data-agent-id="${RECALL_WORKFLOW_IDS.agentId}"]`
  );
  await browser.execute(() =>
    document
      .querySelector<HTMLElement>(
        '[data-testid="chat-toolbar-agent-parameters"][aria-pressed="false"]'
      )
      ?.click()
  );
  await click(edit);
}

async function save() {
  await click(".editor-footer button.el-button--primary");
  await browser.waitUntil(
    () =>
      browser.execute(
        () => !document.querySelector(".base-dialog-container .editor-footer")
      ),
    { timeoutMsg: "保存预设消息后编辑器仍然打开" }
  );
}

async function editRules(value: string) {
  await browser.execute(
    (css, text) => {
      const field = document.querySelector<HTMLTextAreaElement>(css)!;
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    },
    rules,
    value
  );
  await save();
}

async function expectRules(value: string) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (css, expected) =>
          document.querySelector<HTMLTextAreaElement>(css)?.value === expected,
        rules,
        value
      ),
    { timeoutMsg: `重新打开消息后，过滤规则与上次保存的内容不符：${value}` }
  );
}

describe("聊天侧栏的预设消息", () => {
  it("连续保存同一条消息的过滤规则，重载后保留最后一次修改", async () => {
    await openPresets();
    await click(toggle);
    await editRules("gpt");
    await click(edit);
    await expectRules("gpt");
    await editRules("gpt\ndeepseek");
    await browser.refresh();
    await openPresets();
    await expectRules("gpt\ndeepseek");
    // Restore the shared fixture for subsequent chat scenarios.
    await click(toggle);
    await save();
  });
});
