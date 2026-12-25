// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { textMessageParts } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { useMessageSelection } from "./useMessageSelection";
import { resolveScreenshotInitialRange } from "./screenshotSelection";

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
  picker.roles.value = ["assistant"];
  const screenshot = useMessageSelection(() => messages);
  screenshot.reset(picker.nodeIds.value, picker.roles.value);
  expect(screenshot.range.value).toEqual([2, 4]);
  expect(screenshot.selected.value.map((message) => message.id)).toEqual([
    "3",
    "7",
  ]);
  screenshot.toggle("3");
  expect(screenshot.range.value).toEqual([4, 4]);
});
