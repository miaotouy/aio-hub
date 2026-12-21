// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { GoogleGenerateContentStreamDecoder } from "@aiohub/llm-core";
import { NativeToolPreviewBuffer } from "./native-tool-preview";

const diary = {
  name: "diary_create",
  methodName: "写日记",
  toolName: "日记",
  toolId: "vcp:DailyNote",
  registeredMethodName: "create",
};

it("keeps interleaved calls separate when their method names and arguments arrive in pieces", () => {
  const buffer = new NativeToolPreviewBuffer([diary]);
  const content = ["FIRST", "ORDINARY", "SECOND"].map((marker) =>
    JSON.stringify({
      Content:
        marker.padEnd(8191, ".") + '🪶\n"middle\\'.padEnd(8300, ".") + marker,
    })
  );
  const preview = buffer.push(
    "node",
    [2, 1, 0].map((index) => ({
      index,
      name: index === 1 ? "other_create" : "diary_",
      arguments: content[index].slice(0, 8191),
    }))
  );
  expect(preview.calls.every((call) => call.toolId === undefined)).toBe(true);
  let start = 8191;
  for (const end of [
    8192,
    8193,
    8194,
    Math.max(...content.map((text) => text.length)),
  ]) {
    const next = buffer.push(
      "node",
      [2, 0, 1].map((index) => ({
        index,
        name: start === 8191 && index !== 1 ? "create" : undefined,
        arguments: content[index].slice(start, end),
      }))
    );
    for (const [index, call] of next.calls.entries()) {
      const text = content[index].slice(0, end);
      expect(call).toEqual({
        index,
        name: index === 1 ? "other_create" : diary.methodName,
        ...(index !== 1 && { toolId: diary.toolId, methodName: "create" }),
        text,
        length: text.length,
      });
    }
    start = end;
  }
});

it("reads Gemini record fields from typed paths while preserving the entire display text", () => {
  const buffer = new NativeToolPreviewBuffer([diary]);
  const decoder = new GoogleGenerateContentStreamDecoder(true);
  const head = "HEAD\n$.replace: literal".padEnd(16390, ".");
  const fragments = [
    { jsonPath: "$.Content", stringValue: head },
    { jsonPath: "$.Content", stringValue: "🪶TAIL" },
    { jsonPath: "$['replace']", stringValue: "" },
  ];
  let display = "";
  const fields: Record<string, string> = {};
  for (const [index, arg] of fragments.entries()) {
    const frame = {
      candidates: [
        {
          content: {
            parts: [
              {
                functionCall: {
                  ...(index === 1 && { name: diary.name }),
                  partialArgs: [arg],
                  willContinue: index < 2,
                },
              },
            ],
          },
          ...(index === 2 && { finishReason: "STOP" }),
        },
      ],
    };
    const events = decoder.push(
      new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`)
    );
    const deltas = events.flatMap((event) =>
      event.type === "tool-call-delta" ? [event.delta] : []
    );
    const [call] = buffer.push("node", deltas).calls;
    display +=
      (index === 0 ? "$.Content: " : index === 2 ? "\n$['replace']: " : "") +
      arg.stringValue;
    const key = index === 2 ? "replace" : "Content";
    fields[key] = (fields[key] ?? "") + arg.stringValue;
    expect(call).toMatchObject({
      index: 0,
      pathBased: true,
      text: display,
      length: display.length,
      fields,
    });
    expect(call.activeField).toBe(index === 2 ? undefined : key);
    if (index > 0)
      expect(call).toMatchObject({
        toolId: diary.toolId,
        methodName: "create",
      });
  }
  const final = decoder.finish().find((event) => event.type === "tool-call");
  expect(final?.toolCall).toMatchObject({
    id: "call_0",
    previewIndex: 0,
    function: { arguments: JSON.stringify(fields) },
  });
});
