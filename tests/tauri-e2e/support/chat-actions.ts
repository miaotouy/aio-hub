// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { browser } from "@wdio/globals";

// Embedded WebDriver can't dispatch pointer actions in some WebView2 versions.
export async function click(selector: string, text?: string) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (css, label) => {
          const control = [...document.querySelectorAll<HTMLElement>(css)].find(
            (el) =>
              el.offsetWidth &&
              !el.matches(":disabled") &&
              (!label || el.innerText.trim() === label)
          );
          if (!control) return false;
          control.click();
          return true;
        },
        selector,
        text ?? ""
      ),
    { timeout: 15000, timeoutMsg: `控件未就绪：${text ?? selector}` }
  );
}

export async function selectAgentAndNewSession(agentId: string) {
  await browser.waitUntil(
    () =>
      browser.execute(() => !!document.querySelector(".main-layout-wrapper")),
    { timeout: 60000 }
  );
  await browser.execute(() => {
    if (location.pathname === "/llm-chat") return;
    history.pushState({}, "", "/llm-chat");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  const tab = '[aria-label="聊天导航"] [role="tab"]';
  await click(tab, "智能体");
  const agent = `[data-testid="chat-agent-item"][data-agent-id="${agentId}"]`;
  await click(agent);
  await browser.waitUntil(() =>
    browser.execute((css) => !!document.querySelector(css), `${agent}.selected`)
  );
  await click(tab, "会话");
  await click('[data-testid="chat-new-session"]');
}

export async function sendMarker(marker: string) {
  await browser.waitUntil(() =>
    browser.execute((value) => {
      const editor = document.querySelector<HTMLElement>(
        '[data-testid="chat-message-editor"] [contenteditable="true"]'
      );
      if (!editor?.offsetWidth) return false;
      editor.focus();
      return document.execCommand("insertText", false, value);
    }, marker)
  );
  await click('[data-testid="chat-send-message"]');
}

export async function waitForToolCard(
  name: string,
  status?: string,
  audit?: string
) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (tool, state, origin) => {
          const card = document.querySelector<HTMLElement>(
            `[data-testid="chat-tool-call"][data-tool-name="${tool}"]`
          );
          if (!card?.offsetWidth) {
            document
              .querySelector<HTMLButtonElement>(
                '.process-toggle[aria-expanded="false"]'
              )
              ?.click();
            return false;
          }
          if (state && card.dataset.toolStatus !== state) return false;
          if (!origin) return true;
          card
            .querySelector<HTMLButtonElement>(
              '.tool-summary[aria-expanded="false"]'
            )
            ?.click();
          return !!card.querySelector<HTMLElement>(
            `[data-testid="tool-audit-badge"][data-audit-key="${origin}"]`
          )?.offsetWidth;
        },
        name,
        status ?? "",
        audit ?? ""
      ),
    {
      timeout: 12000,
      timeoutMsg: `未看到工具结果：${name} ${status ?? ""} ${audit ?? ""}`,
    }
  );
}
