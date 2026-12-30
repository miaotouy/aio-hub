// Copyright 2025-2026 miaotouy(Github@miaotouy)
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { h } from "vue";
import SessionItem from "./SessionItem.vue";
import {
  sessionMentionDragEvent,
  type SessionMentionDrag,
} from "../message-input/sessionMentionDrag";
import type { ChatSessionIndex } from "../../../../shared/chat/session";

vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ getAgentById: () => null }),
}));
vi.mock("@/tools/agent-manager/utils/agentAssetUtils", () => ({
  resolveAgentAvatarPath: () => "",
}));
vi.mock("@/components/common/Avatar.vue", () => ({
  default: { template: "<span />" },
}));

const session: ChatSessionIndex = {
  id: "session-target",
  name: "目标会话",
  createdAt: "2026-10-22T00:00:00Z",
  updatedAt: "2026-10-22T00:00:00Z",
  lastUserMessageAt: "2026-10-22T00:00:00Z",
  messageCount: 6,
};
let wrapper: VueWrapper;
afterEach(() => {
  wrapper?.unmount();
  vi.useRealTimers();
  document.body.innerHTML = "";
});
const render = () => {
  wrapper = mount(SessionItem, {
    attachTo: document.body,
    props: {
      session,
      active: false,
      compact: true,
      isGenerating: false,
      getFieldLabel: String,
      getRoleLabel: String,
    },
    global: { plugins: [ElementPlus], stubs: { transition: false } },
  });
  return wrapper;
};

describe("dragging a session into the composer", () => {
  const preview = () =>
    document.querySelector<HTMLElement>(".chat-session-drag-preview");
  const pointer = (type: string, x: number, target: EventTarget = window) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
        pointerType: "mouse",
        clientX: x,
        clientY: 50,
      })
    );

  function startDrag() {
    const row = render().element;
    const composer = document.createElement("div");
    composer.dataset.sessionMentionDrop = "";
    document.body.append(composer);
    const events: SessionMentionDrag[] = [];
    composer.addEventListener(sessionMentionDragEvent, (event) => {
      events.push((event as CustomEvent<SessionMentionDrag>).detail);
    });
    // jsdom has no layout. Only the area to the right of the row accepts drops.
    document.elementFromPoint = (x) => (x >= 200 ? composer : row);
    pointer("pointerdown", 10, row);
    return events;
  }

  afterEach(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
  });

  it("shows the dragged session before reaching the composer, follows movement and drops once", () => {
    const events = startDrag();
    pointer("pointermove", 12);
    expect(preview()).toBeNull();
    pointer("pointermove", 60);
    expect(preview()?.textContent).toBe(session.name);
    const position = () => {
      const { left, top, transform, translate } = getComputedStyle(preview()!);
      return [left, top, transform, translate];
    };
    const initial = position();
    pointer("pointermove", 150);
    expect(position()).not.toEqual(initial);
    expect(events).toEqual([]);
    pointer("pointermove", 220);
    pointer("pointerup", 220);
    expect(events).toEqual([
      { phase: "over", sessionId: session.id },
      { phase: "drop", sessionId: session.id },
      { phase: "leave", sessionId: session.id },
    ]);
    expect(preview()).toBeNull();
  });

  it("cancels the preview and pending drop on Escape even if released over the composer", () => {
    const events = startDrag();
    pointer("pointermove", 220);
    expect(preview()?.textContent).toBe(session.name);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(preview()).toBeNull();
    pointer("pointerup", 220);
    expect(events.map(({ phase }) => phase)).toEqual(["over", "leave"]);
  });
});

// Protects menu access and target identity without selecting or closing the session list.
// Uses rendered controls and emitted actions, so internal component refactors stay valid.
describe("session row actions", () => {
  it("keeps the send time through streaming updates and advances on the next user message", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(session.updatedAt));
    render();
    expect(wrapper.get(".session-time").text()).toBe("刚刚");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(wrapper.get(".session-time").text()).toBe("2 分钟前");
    await wrapper.setProps({
      session: { ...session, updatedAt: new Date().toISOString() },
    });
    expect(wrapper.get(".session-time").text()).toBe("2 分钟前");
    await wrapper.setProps({
      session: { ...session, lastUserMessageAt: new Date().toISOString() },
    });
    expect(wrapper.get(".session-time").text()).toBe("刚刚");
  });

  it.each(["button", "contextmenu"])(
    "opens from %s and dispatches to the target session",
    async (entry) => {
      render();
      if (entry === "button") {
        await wrapper.get('button[aria-label="更多操作"]').trigger("click");
      } else {
        await wrapper.trigger("contextmenu", { clientX: 80, clientY: 120 });
      }
      const rename = await vi.waitFor(() => {
        const option = [
          ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
        ].find((item) => item.textContent?.trim() === "重命名");
        expect(option).toBeDefined();
        return option!;
      });
      rename.click();
      expect(wrapper.emitted("command")).toEqual([["rename", session]]);
      expect(wrapper.emitted("click")).toBeUndefined();
    }
  );

  // Opening another row must replace the visible menu and keep actions on the latest target.
  // Covers both entry points through rendered controls, independent of state ownership.
  it.each([
    ["contextmenu", "contextmenu"],
    ["contextmenu", "button"],
    ["button", "contextmenu"],
  ])("replaces %s with %s on another row", async (firstEntry, nextEntry) => {
    const otherSession = {
      ...session,
      id: "session-other",
      name: "另一个会话",
    };
    wrapper = mount(
      {
        render: () =>
          h(
            "div",
            [session, otherSession].map((item) =>
              h(SessionItem, {
                session: item,
                active: false,
                compact: true,
                isGenerating: false,
                getFieldLabel: String,
                getRoleLabel: String,
              })
            )
          ),
      },
      {
        attachTo: document.body,
        global: { plugins: [ElementPlus], stubs: { transition: false } },
      }
    );
    const rows = wrapper.findAllComponents(SessionItem);
    const open = async (row: VueWrapper, entry: string) => {
      if (entry === "button") {
        await row.get('button[aria-label="更多操作"]').trigger("click");
      } else {
        await row.trigger("contextmenu", { clientX: 80, clientY: 120 });
      }
    };
    const visibleRenameOptions = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter(
        (item) =>
          item.textContent?.trim() === "重命名" &&
          item.closest('[aria-hidden="false"]')
      );

    await open(rows[0], firstEntry);
    await vi.waitFor(() => expect(visibleRenameOptions()).toHaveLength(1));
    await open(rows[1], nextEntry);
    const rename = await vi.waitFor(() => {
      expect(
        rows[1].get('[aria-haspopup="menu"]').attributes("aria-expanded")
      ).toBe("true");
      const options = visibleRenameOptions();
      expect(options).toHaveLength(1);
      return options[0];
    });
    rename.click();
    expect(rows[0].emitted("command")).toBeUndefined();
    expect(rows[1].emitted("command")).toEqual([["rename", otherSession]]);
    expect(rows[0].emitted("click")).toBeUndefined();
    expect(rows[1].emitted("click")).toBeUndefined();
  });
  it("keeps action keys separate from session activation", async () => {
    render();
    const menuButton = wrapper.get('button[aria-label="更多操作"]');
    await menuButton.trigger("keydown", { key: "Enter" });
    const favoriteButton = wrapper.get('button[aria-label="收藏会话"]');
    await favoriteButton.trigger("keydown", { key: " " });
    await favoriteButton.trigger("click");
    expect(wrapper.emitted("toggle-favorite")).toEqual([[session]]);
    expect(wrapper.emitted("click")).toBeUndefined();
    await wrapper.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("click")).toEqual([[session]]);
  });
});
