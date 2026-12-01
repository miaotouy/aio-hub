import { describe, expect, it, vi } from "vitest";
import {
  anthropicMessagesAdapter,
  executeProviderRequest,
  executeProviderWireRequest,
  googleGenerateContentAdapter,
  openAiCompatibleAdapter,
  openAiResponsesAdapter,
  type LlmTransport,
  type ProviderProfile,
  type WireRequest,
} from "../src";

const profile: ProviderProfile = {
  provider: "openai-compatible",
  baseUrl: "https://example.com/v1",
  apiKey: "test-key",
};

const request = {
  model: "test-model",
  messages: [{ role: "user" as const, content: "Hello" }],
};

describe("provider executor", () => {
  it("keeps a completed reply when the server resets the body after DONE", async () => {
    const closed = vi.fn();
    const onEvent = vi.fn();
    const result = await executeProviderRequest({
      adapter: openAiCompatibleAdapter,
      profile,
      request: { ...request, stream: true },
      transport: {
        send: async () => ({
          status: 200,
          statusText: "OK",
          headers: { "content-type": "text/event-stream" },
          body: (async function* () {
            try {
              yield new TextEncoder().encode(
                'data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
              );
              throw new DOMException("Connection reset", "AbortError");
            } finally {
              closed();
            }
          })(),
        }),
      },
      transportOptions: { requestId: "completed-before-close" },
      onEvent,
    });
    expect(result.content).toBe("Done");
    expect(closed).toHaveBeenCalledOnce();
    expect(onEvent).toHaveBeenLastCalledWith({
      type: "completed",
      response: expect.objectContaining({ content: "Done" }),
    });
  });

  it("builds, sends and parses a non-streaming request", async () => {
    const send = vi.fn<LlmTransport["send"]>(async () => ({
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body: chunks(
        JSON.stringify({
          choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
        })
      ),
    }));

    await expect(
      executeProviderRequest({
        adapter: openAiCompatibleAdapter,
        profile,
        request,
        transport: { send },
        transportOptions: { requestId: "request-1" },
      })
    ).resolves.toEqual(expect.objectContaining({ content: "Done" }));
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://example.com/v1/chat/completions",
        streaming: false,
      }),
      { requestId: "request-1" }
    );
  });

  it("decodes a streaming wire response and emits canonical events", async () => {
    const wireRequest: WireRequest = {
      method: "POST",
      url: "https://example.com/v1/chat/completions",
      headers: {},
      body: { kind: "json", value: {} },
      streaming: true,
    };
    const onEvent = vi.fn();
    const fixture = [
      'data: {"choices":[{"delta":{"reasoning_content":"think"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ].join("");

    const result = await executeProviderWireRequest({
      adapter: openAiCompatibleAdapter,
      request: { ...request, stream: true },
      wireRequest,
      transport: {
        send: async () => ({
          status: 200,
          statusText: "OK",
          headers: { "content-type": "text/event-stream" },
          body: chunks(fixture, 1),
        }),
      },
      transportOptions: { requestId: "request-2" },
      onEvent,
    });

    expect(result).toEqual(
      expect.objectContaining({
        content: "done",
        reasoningContent: "think",
        finishReason: "stop",
      })
    );
    expect(onEvent).toHaveBeenCalledWith({
      type: "reasoning-delta",
      delta: "think",
    });
    expect(onEvent).toHaveBeenCalledWith({ type: "text-delta", delta: "done" });
    expect(onEvent).toHaveBeenLastCalledWith({
      type: "completed",
      response: expect.objectContaining({ content: "done" }),
    });
  });

  it("rejects an OpenAI-compatible stream that ends without a terminal event", async () => {
    const wireRequest: WireRequest = {
      method: "POST",
      url: "https://example.com/v1/chat/completions",
      headers: {},
      body: { kind: "json", value: {} },
      streaming: true,
    };

    await expect(
      executeProviderWireRequest({
        adapter: openAiCompatibleAdapter,
        request: { ...request, stream: true },
        wireRequest,
        transport: {
          send: async () => ({
            status: 200,
            statusText: "OK",
            headers: { "content-type": "text/event-stream" },
            body: chunks(
              'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}\n\n'
            ),
          }),
        },
        transportOptions: { requestId: "request-interrupted" },
      })
    ).rejects.toMatchObject({ code: "UPSTREAM_INCOMPLETE" });
  });

  it.each([
    [
      openAiResponsesAdapter,
      [{ type: "response.output_text.delta", delta: "partial" }, "[DONE]"],
    ],
    [
      anthropicMessagesAdapter,
      [
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "partial" },
        },
        {
          type: "content_block_start",
          index: 1,
          content_block: { type: "tool_use", id: "id", name: "lookup" },
        },
        { type: "content_block_stop", index: 1 },
      ],
    ],
    [
      googleGenerateContentAdapter,
      [
        {
          candidates: [
            {
              content: {
                parts: [
                  { text: "partial" },
                  { functionCall: { name: "lookup" } },
                ],
              },
            },
          ],
        },
      ],
    ],
    [
      openAiCompatibleAdapter,
      [
        {
          choices: [
            {
              delta: {
                content: "partial",
                tool_calls: [
                  {
                    index: 0,
                    id: "id",
                    function: { name: "lookup", arguments: "{}" },
                  },
                ],
              },
            },
          ],
        },
        "[DONE]",
      ],
    ],
  ])(
    "preserves streamed text without releasing tools when $0.id lacks a terminal result",
    async (adapter, frames) => {
      const onEvent = vi.fn();
      const fixture = frames
        .map(
          (frame) =>
            `data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`
        )
        .join("");
      await expect(
        executeProviderWireRequest({
          adapter,
          request: { ...request, stream: true },
          wireRequest: {
            url: profile.baseUrl,
            method: "POST",
            headers: {},
            streaming: true,
          },
          transport: {
            send: async () => ({
              status: 200,
              statusText: "OK",
              headers: { "content-type": "text/event-stream" },
              body: chunks(fixture),
            }),
          },
          transportOptions: { requestId: "incomplete" },
          onEvent,
        })
      ).rejects.toMatchObject({ code: "UPSTREAM_INCOMPLETE" });
      expect(onEvent).toHaveBeenCalledWith({
        type: "text-delta",
        delta: "partial",
      });
      expect(onEvent).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "tool-call" })
      );
      expect(onEvent).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "completed" })
      );
    }
  );
});

async function* chunks(value: string, size = value.length) {
  const bytes = new TextEncoder().encode(value);
  for (let index = 0; index < bytes.length; index += size) {
    yield bytes.slice(index, index + size);
  }
}
