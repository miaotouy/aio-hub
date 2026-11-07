// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { ChannelDiagnosticJournal } from "../src/background-runtime/channel-diagnostics";
const route = {
  actualProfileId: "p",
  actualModelId: "m",
  providerType: "openai-compatible",
  adapterId: "openai",
};

// Protects useful wire diagnostics while keeping credentials out of headers, URLs, bodies and split chunks.
it("redacts credentials across the full diagnostic trace without losing compiled request metadata", () => {
  const secret = "fixture/key+private",
    journal = new ChannelDiagnosticJournal([secret]);
  const capture = journal.capture(route);
  capture.observer!.onRequest!({
    requestId: "business-id",
    startedAt: 1,
    request: {
      method: "POST",
      url: `https://user:password@fixture.invalid/v1?key=other-value&model=m`,
      headers: {
        Authorization: `Bearer ${secret}`,
        "x-custom-secret": "unknown",
        "Content-Type": "application/json",
      },
      streaming: true,
      body: {
        kind: "json",
        value: {
          model: "m",
          tools: [{ type: "function" }],
          api_key: "other-value",
          nested: { note: secret },
        },
      },
    },
  });
  const text = `data: ${secret} ${encodeURIComponent(secret)} 中文\n`;
  const data = new TextEncoder().encode(text);
  for (const byte of data)
    capture.observer!.onResponseChunk!({
      requestId: "business-id",
      receivedAt: 2,
      chunk: new Uint8Array([byte]),
    });
  capture.complete({ content: "done" });
  const trace = journal.read();
  const request = trace.events.find((event) => event.type === "request")!;
  expect(request).toMatchObject({
    event: {
      requestId: "business-id",
      request: {
        headers: {
          Authorization: "[REDACTED]",
          "x-custom-secret": "[REDACTED]",
          "Content-Type": "application/json",
        },
        body: {
          value: {
            model: "m",
            tools: [{ type: "function" }],
            api_key: "[REDACTED]",
            nested: { note: "[REDACTED]" },
          },
        },
      },
    },
  });
  const json = JSON.stringify(trace);
  expect(json).not.toContain(secret);
  expect(json).not.toContain("other-value");
  expect(json).not.toContain("user:password");
  const raw = trace.events
    .flatMap((event) =>
      event.type === "chunk"
        ? [Buffer.from(event.event.base64, "base64").toString("utf8")]
        : []
    )
    .join("");
  expect(raw).toBe("data: [REDACTED] [REDACTED] 中文\n");
  expect(trace.cursor).toBe(journal.cursor);
  expect(journal.read(trace.cursor).events).toEqual([]);
});

// Trace capacity and consumer mutations must not affect the upstream operation or retained records.
it("bounds diagnostic retention independently and returns isolated cursor pages", () => {
  const journal = new ChannelDiagnosticJournal([], 350);
  const capture = journal.capture(route);
  const first = journal.read();
  first.events[0].captureId = "mutated";
  expect(journal.read().events[0].captureId).toBe("1");
  expect(() =>
    capture.observer!.onResponseChunk!({
      requestId: "r",
      receivedAt: 2,
      chunk: new TextEncoder().encode("x".repeat(1000)),
    })
  ).not.toThrow();
  expect(() => capture.complete({ content: "success" })).not.toThrow();
  const trace = journal.read();
  expect(trace.truncated).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(trace.events))).toBeLessThan(350);
  expect(() => journal.read(trace.cursor + 1)).toThrow("游标");
});

it("preserves Unicode when the redaction tail boundary falls inside a surrogate pair", () => {
  const journal = new ChannelDiagnosticJournal(["long-enough-fixture"]),
    capture = journal.capture(route);
  const text = "🙂" + "x".repeat(17);
  capture.observer!.onResponseChunk!({
    requestId: "unicode",
    receivedAt: 2,
    chunk: new TextEncoder().encode(text),
  });
  capture.complete({ content: text });
  const restored = journal
    .read()
    .events.flatMap((event) =>
      event.type === "chunk"
        ? [Buffer.from(event.event.base64, "base64").toString("utf8")]
        : []
    )
    .join("");
  expect(restored).toBe(text);
});
