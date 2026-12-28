// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { textMessageParts } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { useMessageSelection } from "./useMessageSelection";
import { resolveScreenshotInitialRange } from "./screenshotSelection";
import MessageRangePanel from "./MessageRangePanel.vue";

it("selects the complete displayed reply and question across intermediate tools", () => {
  const messages: ChatMessageNode[] = [
    "user",
    "assistant",
    "tool",
    "assistant",
  ].map((role, index) => ({
    id: String(index),
    parentId: index ? String(index - 1) : null,
    childrenIds: [],
    status: "complete",
    role: role as ChatMessageNode["role"],
    content: textMessageParts("example"),
    metadata:
      index === 1
        ? {
            toolCallsRequested: [
              {
                requestId: "read",
                toolName: "read",
                args: {},
                status: "completed",
              },
            ],
          }
        : index === 2
          ? {
              toolCall: {
                requestId: "read",
                toolName: "read",
                status: "success",
              },
            }
          : {},
  }));
  expect(resolveScreenshotInitialRange(messages, "3", true)).toEqual([0, 3]);
  expect(resolveScreenshotInitialRange(messages, "1", true)).toEqual([0, 3]);
  expect(resolveScreenshotInitialRange(messages, "3", false)).toEqual([2, 3]);
  expect(resolveScreenshotInitialRange([], undefined, true)).toEqual([0, -1]);
});

it("numbers the filtered messages, preserves holes across role switches and restores them for screenshots", () => {
  const messages: ChatMessageNode[] = Array.from({ length: 8 }, (_, i) => ({
    id: String(i),
    role: i % 2 ? "assistant" : "user",
    status: "complete",
    parentId: null,
    childrenIds: [],
    content: textMessageParts(String(i)),
  }));
  const picker = useMessageSelection(() => messages);
  picker.roles.value = ["assistant"];
  expect(picker.range.value).toEqual([1, 4]);
  picker.selectRange([2, 4]);
  picker.toggle("5");
  expect(picker.nodeIds.value).toEqual(["3", "7"]);
  picker.roles.value = ["user"];
  expect(picker.selected.value).toHaveLength(0);
  const snapshot = picker.snapshot();
  const screenshot = useMessageSelection(() => snapshot.messages);
  screenshot.reset(snapshot.ids, snapshot.roles);
  expect(screenshot.selected.value).toHaveLength(0);
  screenshot.roles.value = ["assistant"];
  expect(screenshot.range.value).toEqual([2, 4]);
  expect(screenshot.selected.value.map((message) => message.id)).toEqual([
    "3",
    "7",
  ]);
  screenshot.toggle("3");
  expect(screenshot.range.value).toEqual([4, 4]);
});

it("keeps the dragged range and a skipped tool result when the handle is released", async () => {
  const messages: ChatMessageNode[] = [
    "user",
    "user",
    "assistant",
    "tool",
    "assistant",
  ].map((role, index) => ({
    id: String(index),
    role: role as ChatMessageNode["role"],
    parentId: index ? String(index - 1) : null,
    childrenIds: [],
    status: "complete",
    content: textMessageParts(String(index)),
    metadata:
      role === "tool"
        ? {
            toolCall: {
              requestId: "forecast",
              toolName: "Weather",
              status: "success",
            },
          }
        : {},
  }));
  const selection = useMessageSelection(() => messages);
  const panel = mount(MessageRangePanel, { props: { selection } });
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 200, 24));
  try {
    await panel.get("button[aria-expanded]").trigger("click");
    await panel.findAll('input[type="checkbox"]')[3].setValue(false);
    await panel
      .findAll('[role="slider"]')[0]
      .trigger("mousedown", { clientX: 0 });
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 50 }));
    await nextTick();
    expect(
      panel
        .findAll<HTMLInputElement>('[role="spinbutton"]')
        .map((input) => input.element.value)
    ).toEqual(["2", "5"]);
    expect(
      panel
        .findAll<HTMLInputElement>('input[type="checkbox"]')
        .map((input) => input.element.checked)
    ).toEqual([false, true, true, false, true]);
    window.dispatchEvent(new MouseEvent("mouseup"));
    await vi.waitFor(() =>
      expect(selection.nodeIds.value).toEqual(["1", "2", "4"])
    );
    selection.fillRange();
    expect(selection.nodeIds.value).toEqual(["1", "2", "3", "4"]);
  } finally {
    bounds.mockRestore();
    panel.unmount();
  }
});
