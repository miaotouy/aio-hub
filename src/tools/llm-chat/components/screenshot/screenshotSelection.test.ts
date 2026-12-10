// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { textMessageParts } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";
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
