// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import {
  createToolRequestExecutor,
  type ToolRequestClient,
} from "../../../backend/tool-calling/request-executor";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import type { ToolTaskCommand, ToolTaskSnapshot } from "@/shared/runtime/tools";
import type { ParsedToolRequest } from "../../../shared/tool-calling/types";
it("projects a durable canvas candidate for chat approval while preserving the submitted file command", async () => {
  const details = {
    type: "canvasFileEdit",
    candidateId: "candidate",
    path: "index.html",
    change: { before: "old", after: "new", truncated: false },
  };
  const pending: ToolTaskSnapshot = {
    id: "task",
    operationId: "operation",
    toolId: "web-canvas",
    method: "write_canvas_file",
    status: "waitingApproval",
    createdAt: 1,
    updatedAt: 1,
    approval: {
      id: "approval",
      kind: "tool",
      title: "Edit",
      details,
      status: "pending",
      requestedAt: 1,
    },
  };
  const submit = vi.fn(async (_command: ToolTaskCommand) => pending);
  const onBeforeExecute = vi.fn(async () => "approved" as const);
  const client: ToolRequestClient = {
    submitUser: submit,
    submitAgent: submit,
    waitForTask: async (_, observer) => {
      expect(
        await observer?.onApproval?.(pending, new AbortController().signal)
      ).toBe("approve");
      return {
        ...pending,
        status: "completed",
        result: { candidateId: "candidate" },
      };
    },
  };
  const request: ParsedToolRequest = {
    requestId: "request",
    toolId: "web-canvas",
    methodName: "write_canvas_file",
    toolName: "web-canvas.write_canvas_file",
    rawBlock: "",
    args: { path: "index.html", content: "new" },
  };
  const result = await createToolRequestExecutor(client)([request], {
    caller: "user",
    config: DEFAULT_TOOL_CALL_CONFIG,
    onBeforeExecute,
  });
  expect(result[0].status).toBe("success");
  expect(submit.mock.calls[0][0].args).toEqual({
    path: "index.html",
    content: "new",
  });
  expect(request.args).toEqual({ path: "index.html", content: "new" });
  expect(onBeforeExecute).toHaveBeenCalledWith(
    expect.objectContaining({
      args: {
        type: "canvasFileEdit",
        candidateId: "candidate",
        path: "index.html",
      },
    }),
    expect.objectContaining({ effectiveArgs: details })
  );
});
