// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../../../../shared/chat/content";
import { mount, type VueWrapper } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defineComponent, h, KeepAlive, nextTick, ref } from "vue";
import {
  closeAllFloatingMessages,
  floatingMessages,
} from "@/utils/customMessage";
import MessageMenubar from "../MessageMenubar.vue";
import {
  provideMessageReadingArea,
  useMessageToolbarPresence,
} from "../../../composables/ui/useMessageReadingArea";
import { useChatSettings } from "../../../composables/settings/useChatSettings";
import type { ChatMessageNode } from "../../../../../shared/chat/types/message";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../../../shared/chat/session";

vi.mock("../../../composables/settings/useChatSettings", async () => {
  const { ref } = await import("vue");
  const settings = ref({
    uiPreferences: {
      messageToolbar: {
        version: 1,
        pinnedActionIds: ["copy"],
        expanded: false,
      },
    },
    translation: {
      enabled: true,
      messageTargetLang: "英语",
      targetLangList: ["英语", "日语"],
    },
  });
  return {
    useChatSettings: () => ({
      settings,
      revision: ref("saved"),
      loadSettings: vi.fn(async () => {}),
      saveMessageToolbarLayout: vi.fn(async () => ({ revision: "saved" })),
    }),
  };
});
vi.mock("../../../stores/llmChatStore", () => ({
  useLlmChatStore: () => ({
    currentSessionDetail: null,
    currentSession: null,
    isNodeGenerating: () => false,
  }),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ getAgentById: vi.fn() }),
}));
vi.mock("../../../composables/ui/useModelReselection", () => ({
  useModelReselection: () => ({
    getTemporaryModelPayload: vi.fn(),
    openModelReselectDialog: vi.fn(),
  }),
}));
vi.mock("@/tools/llm-chat/composables/ui/useLlmChatUiState", async () => {
  const { ref } = await import("vue");
  return { useLlmChatUiState: () => ({ currentAgentId: ref(null) }) };
});
vi.mock("@/composables/useWindowSyncBus", () => ({
  useWindowSyncBus: () => ({ windowType: "main" }),
}));
vi.mock("@/composables/useThemeAppearance", async () => {
  const { ref } = await import("vue");
  return { useThemeAppearance: () => ({ appearanceSettings: ref({}) }) };
});
vi.mock("../../export/ExportBranchDialog.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("../MessageDataEditor.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("../BranchSelector.vue", () => ({ default: { template: "<div />" } }));

let wrapper: VueWrapper | undefined;
const active = ref(true);
function message(): ChatMessageNode {
  return {
    id: "snapshot-message",
    parentId: null,
    childrenIds: [],
    role: "assistant",
    status: "complete",
    content: textMessageParts("example"),
    metadata: {
      sessionVariableSnapshot: {
        values: { hp: 10, mana: 20 },
        changes: [
          { path: "hp", op: "+", opValue: 5, oldValue: 5, newValue: 10 },
        ],
      },
    },
  };
}
function mountMenubar(pinned = false, compact = false, withSession = false) {
  const { settings } = useChatSettings();
  settings.value.uiPreferences.messageToolbar.pinnedActionIds = pinned
    ? ["copy", "variables"]
    : ["copy"];
  const currentMessage = ref(message());
  wrapper = mount(
    defineComponent({
      setup: () => () =>
        h(KeepAlive, null, {
          default: () =>
            active.value
              ? h(MessageMenubar, {
                  message: currentMessage.value,
                  compact,
                  siblings: [],
                  currentSiblingIndex: 0,
                  ...(withSession
                    ? {
                        sessionDetail: {
                          id: "session",
                          updatedAt: "2026-01-01T00:00:00.000Z",
                          nodes: {
                            [currentMessage.value.id]: currentMessage.value,
                          },
                          rootNodeId: currentMessage.value.id,
                          activeLeafId: currentMessage.value.id,
                          history: [],
                          historyIndex: -1,
                        } satisfies ChatSessionDetail,
                        sessionIndex: {
                          id: "session",
                          name: "Example session",
                          messageCount: 1,
                          createdAt: "2026-01-01T00:00:00.000Z",
                          updatedAt: "2026-01-01T00:00:00.000Z",
                        } satisfies ChatSessionIndex,
                      }
                    : {}),
                })
              : null,
        }),
    }),
    {
      attachTo: document.body,
      global: {
        plugins: [ElementPlus],
        stubs: { transition: false },
        directives: { loading: () => undefined },
      },
    }
  );
  return { bar: wrapper.findComponent(MessageMenubar), currentMessage };
}
async function click(selector: string) {
  // Each physical click is a separate browser task, including outside-click handling.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const button = document.querySelector<HTMLElement>(selector);
  expect(button, selector).not.toBeNull();
  button!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  button!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  await nextTick();
  button!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  button!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  await nextTick();
}
async function waitPresent(selector: string) {
  await vi.waitFor(() =>
    expect(document.querySelector(selector)).not.toBeNull()
  );
}
async function waitGone(selector: string) {
  await vi.waitFor(() => expect(document.querySelector(selector)).toBeNull());
}
async function openVariables(pinned: boolean) {
  if (!pinned) {
    await click('[data-testid="message-toolbar-more"]');
    await waitPresent(".llm-chat-message-toolbar-popover");
  }
  await click('[data-action-id="variables"]');
  await waitPresent(".message-variable-snapshot");
}
beforeEach(() => {
  active.value = true;
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  document.body.replaceChildren();
});

// Protects released action lifetime and one-shot command dispatch, with permanent toolbar controls preserved.
it("releases more-menu content after invoking an action and reopens with working commands", async () => {
  const { bar } = mountMenubar();
  expect(
    document.querySelector(".llm-chat-message-toolbar-popover")
  ).toBeNull();
  await click('[data-testid="message-toolbar-more"]');
  await waitPresent('[data-action-id="screenshot"]');
  await click('[data-action-id="screenshot"]');
  await vi.waitFor(() => expect(bar.emitted("screenshot")).toEqual([[]]));
  await waitGone(".llm-chat-message-toolbar-popover");
  expect(document.activeElement).toBe(
    document.querySelector('[data-testid="message-toolbar-more"]')
  );
  await click('[data-testid="message-toolbar-more"]');
  await waitPresent('[data-action-id="screenshot"]');
  await click('[data-action-id="screenshot"]');
  await vi.waitFor(() => expect(bar.emitted("screenshot")).toHaveLength(2));
});

it("keeps the open menu usable when its message scrolls away, then releases the toolbar", async () => {
  const viewport = ref<HTMLElement | null>(null);
  const rows = ref<HTMLElement | null>(null);
  const menu = '[data-testid="message-toolbar-more"]';
  const popover = ".llm-chat-message-toolbar-popover";
  const screenshot = vi.fn();
  const sample = message();
  let top = 200;
  let refresh!: () => void;
  const Row = defineComponent({
    setup() {
      const { toolbarAnchor, toolbar, showToolbar } = useMessageToolbarPresence();
      return () =>
        h("div", { class: "message-slot" }, [
          h("div", { ref: toolbarAnchor }, [
            showToolbar.value &&
              h(MessageMenubar, {
                ref: toolbar,
                message: sample,
                siblings: [],
                currentSiblingIndex: 0,
                onScreenshot: screenshot,
              }),
          ]),
        ]);
    },
  });
  wrapper = mount(
    defineComponent({
      setup() {
        refresh = provideMessageReadingArea({ viewport, rows, active }).refresh;
        return () =>
          h("div", { ref: viewport }, [
            h("div", { ref: rows }, [h(Row), h("div", { class: "message-slot" })]),
          ]);
      },
    }),
    {
      attachTo: document.body,
      global: { plugins: [ElementPlus], stubs: { transition: false } },
    }
  );
  viewport.value!.getBoundingClientRect = () => new DOMRect(0, 0, 500, 500);
  const [row, tail] = Array.from(rows.value!.children);
  row.getBoundingClientRect = () => new DOMRect(0, top, 500, 100);
  tail.getBoundingClientRect = () => new DOMRect(0, top + 300, 500, 100);
  await waitPresent(menu);
  await click(menu);
  await waitPresent(popover);

  top = -1000;
  refresh();
  // Let the reading range observe the new positions before invoking the open menu.
  await new Promise(requestAnimationFrame);
  await click('[data-action-id="screenshot"]');
  expect(screenshot).toHaveBeenCalledOnce();
  await waitGone(menu);
  await waitGone(popover);

  top = 200;
  refresh();
  await waitPresent(menu);
  await click(menu);
  await waitPresent(popover);
});

it("offers compression through the selected message when a session is available", async () => {
  const { bar } = mountMenubar(false, false, true);

  await click('[data-testid="message-toolbar-more"]');
  await click('[data-testid="message-compress-to-here"]');

  expect(bar.emitted("compress-to-here")).toEqual([[]]);
  await waitGone(".llm-chat-message-toolbar-popover");
});

// The detail dialog must outlive its originating menu, retain filters and restore a connected focus target.
it.each([false, true])(
  "keeps variable details and shared filters usable after disposing their %s pinned source",
  async (pinned) => {
    const { currentMessage } = mountMenubar(pinned);
    await openVariables(pinned);
    const input = document.querySelector<HTMLInputElement>(
      ".message-variable-snapshot input"
    )!;
    input.value = "hp";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await click(".snapshot-toolbar button");
    await click('[aria-label="查看变量详情"]');
    await waitPresent('[role="dialog"]');
    await waitGone(".message-variable-snapshot");
    await waitGone(".llm-chat-message-toolbar-popover");
    expect(
      [...document.querySelectorAll(".table-code")].map((e) =>
        e.textContent?.trim()
      )
    ).toEqual(["hp"]);
    const next = message();
    next.metadata!.sessionVariableSnapshot!.values.hp = 12;
    currentMessage.value = next;
    await vi.waitFor(() =>
      expect(
        document.querySelector(".table-value-cell .new-value")?.textContent
      ).toBe("12")
    );
    const detailInput = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input[placeholder="搜索变量路径..."]'
    )!;
    detailInput.value = "mana";
    detailInput.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    expect(document.querySelectorAll(".table-code")).toHaveLength(0);
    await click('[role="dialog"] input[type="checkbox"]');
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll(".table-code")].map((e) =>
          e.textContent?.trim()
        )
      ).toEqual(["mana"])
    );
    await click('[role="dialog"] .dialog-close-btn');
    await waitGone('[role="dialog"]');
    expect(document.activeElement).toBe(
      document.querySelector(
        pinned
          ? '[data-action-id="variables"]'
          : '[data-testid="message-toolbar-more"]'
      )
    );
    await openVariables(pinned);
    expect(
      document.querySelector<HTMLInputElement>(
        ".message-variable-snapshot input"
      )!.value
    ).toBe("mana");
    expect(
      [...document.querySelectorAll(".item-path code")].map((e) =>
        e.textContent?.trim()
      )
    ).toEqual(["mana"]);
    await click('[aria-label="查看变量详情"]');
    await waitPresent('[role="dialog"]');
    active.value = false;
    await waitGone('[role="dialog"]');
    await waitGone(".llm-chat-message-toolbar-popover");
  }
);

// Nested translation commands must survive pointer clicks and release together with their owner.
it("dispatches nested translation commands before reclaiming the more menu", async () => {
  const { bar } = mountMenubar();
  await click('[data-testid="message-toolbar-more"]');
  await waitPresent('[data-action-id="translate"]');
  await click('[data-action-id="translate"]');
  await waitPresent(".translation-mode-switch");
  await click(".mode-switch-btn");
  await vi.waitFor(() =>
    expect(bar.emitted("change-translation-mode")).toEqual([["translation"]])
  );
  expect(
    document.querySelector(".llm-chat-message-toolbar-popover")
  ).not.toBeNull();
  await click('.el-dropdown-menu__item:not([aria-disabled="true"])');
  await vi.waitFor(() => expect(bar.emitted("translate")).toEqual([["英语"]]));
  await waitGone(".translation-mode-switch");
  await click("body");
  await waitGone(".llm-chat-message-toolbar-popover");
  await click('[data-testid="message-toolbar-more"]');
  await waitPresent('[data-action-id="translate"]');
  await click('[data-action-id="translate"]');
  await waitPresent(".translation-mode-switch");
  active.value = false;
  await waitGone(".translation-mode-switch");
  await waitGone(".llm-chat-message-toolbar-popover");
});

// A pinned source survives KeepAlive, so its teleported contents need their own deactivation cleanup.
it.each(["variables", "translate"] as const)(
  "reclaims the pinned %s popup on deactivation and reopens on return",
  async (actionId) => {
    mountMenubar(true);
    const { settings } = useChatSettings();
    settings.value.uiPreferences.messageToolbar.pinnedActionIds.push(
      "translate"
    );
    await nextTick();
    const trigger = `[data-action-id="${actionId}"]`;
    const popup =
      actionId === "variables"
        ? ".message-variable-snapshot"
        : ".translation-mode-switch";
    await click(trigger);
    await waitPresent(popup);
    active.value = false;
    await waitGone(popup);
    active.value = true;
    await waitPresent(trigger);
    expect(document.querySelector(popup)).toBeNull();
    await click(trigger);
    await waitPresent(popup);
  }
);

it("紧凑段将固定操作排在菜单前面，保留工具栏偏好", async () => {
  const { bar } = mountMenubar(true, true);
  const { settings } = useChatSettings();
  const original = JSON.stringify(settings.value.uiPreferences.messageToolbar);
  expect(
    bar
      .findAll("[data-action-id]")
      .map((button) => button.attributes("data-action-id"))
  ).toEqual([]);
  await click('[data-testid="message-toolbar-more"]');
  await waitPresent(".llm-chat-message-toolbar-popover");
  expect(
    Array.from(document.querySelectorAll(".overflow-actions [data-action-id]"))
      .slice(0, 2)
      .map((el) => el.getAttribute("data-action-id"))
  ).toEqual(["copy", "variables"]);
  expect(
    document.querySelector('[data-action-id="regenerate"]')
  ).not.toBeNull();
  expect(JSON.stringify(settings.value.uiPreferences.messageToolbar)).toBe(
    original
  );
});

it("copies the current message body and reports a rejected write", async () => {
  const writeText = vi
    .fn<Clipboard["writeText"]>()
    .mockResolvedValueOnce(undefined);
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  try {
    const { currentMessage, bar } = mountMenubar();
    const copy = bar.get('[data-action-id="copy"]');
    const text = "**正文**\n第二行";
    currentMessage.value = {
      ...message(),
      content: [
        { id: "r", type: "reasoning", text: "思考" },
        ...textMessageParts(text),
      ],
    };
    await nextTick();
    await copy.trigger("click");
    expect(writeText.mock.calls).toEqual([[text]]);
    await vi.waitFor(() => expect(copy.classes()).toContain("menu-btn-active"));

    writeText.mockRejectedValueOnce(
      new DOMException("Denied", "NotAllowedError")
    );
    await copy.trigger("click");
    await vi.waitFor(() => {
      expect(floatingMessages.some((item) => item.type === "error")).toBe(true);
      expect(copy.classes()).not.toContain("menu-btn-active");
    });
  } finally {
    closeAllFloatingMessages();
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it.each(["copy-markdown", "copy-text"])("copies the selected format through %s and returns focus", async (action) => {
  const writeText = vi.fn<Clipboard["writeText"]>().mockResolvedValue(undefined);
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    const { currentMessage } = mountMenubar();
    currentMessage.value.content = textMessageParts("<h2>标题</h2><p>正文 <b>加粗</b></p>");
    const before = JSON.stringify(currentMessage.value);
    await click('[data-testid="message-toolbar-more"]');
    await waitPresent(`[data-action-id="${action}"]`);
    await click(`[data-action-id="${action}"]`);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText.mock.calls[0][0]).toBe(action === "copy-markdown" ? "## 标题\n\n正文 **加粗**" : "标题\n\n正文 加粗");
    expect(JSON.stringify(currentMessage.value)).toBe(before);
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("data-testid")).toBe("message-toolbar-more"));
  } finally {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});
