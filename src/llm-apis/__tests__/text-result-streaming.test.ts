// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import type { LlmTransport } from "@aiohub/llm-core";
import type { LlmProfile } from "../../types/llm-profiles";
import { prepareResultContract } from "../text-result";
import { executeOpenAiChat } from "../adapters/openai/chat-executor";
import { executeOpenAiResponses } from "../adapters/openai/responses-executor";
import { executeClaudeChat } from "../adapters/anthropic/chat-executor";
import { executeCohereChat } from "../adapters/cohere/chat-executor";

const name = "submit_commit_message";
const first = '{"message":"feat: 首段';
const last = '\\n\\"引号\\" \\\\路径 \\uD83D\\uDE00"}';
const raw = first + last;
const text = JSON.parse(raw).message as string;
const sse = (...events: unknown[]) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
const call = (argumentsText: string) => ({
  id: "r",
  function: { name, arguments: argumentsText },
});

// Real protocol decoding and application adapters must publish the first
// result before the transport is allowed to send the final arguments.
it.each([
  {
    type: "openai" as const,
    execute: executeOpenAiChat,
    start: sse(
      { choices: [{ delta: { content: "下面是提交信息：" } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  ...call(""),
                  function: { name: "submit_commit_", arguments: "" },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, function: { name: "message", arguments: first } },
              ],
            },
          },
        ],
      }
    ),
    end:
      sse({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: last } }],
            },
            finish_reason: "tool_calls",
          },
        ],
      }) + "data: [DONE]\n\n",
  },
  {
    type: "openai-responses" as const,
    execute: executeOpenAiResponses,
    start: sse(
      {
        type: "response.output_item.added",
        output_index: 2,
        item: {
          id: "item",
          call_id: "r",
          type: "function_call",
          name,
          arguments: "",
        },
      },
      {
        type: "response.function_call_arguments.delta",
        item_id: "item",
        delta: first,
      }
    ),
    end: sse(
      {
        type: "response.function_call_arguments.delta",
        item_id: "item",
        delta: last,
      },
      {
        type: "response.output_item.done",
        output_index: 2,
        item: {
          id: "item",
          call_id: "r",
          type: "function_call",
          name,
          arguments: raw,
        },
      },
      {
        type: "response.completed",
        response: {
          id: "response",
          status: "completed",
          output: [
            { type: "function_call", call_id: "r", name, arguments: raw },
          ],
        },
      }
    ),
  },
  {
    type: "claude" as const,
    execute: executeClaudeChat,
    start: sse(
      {
        type: "content_block_start",
        index: 2,
        content_block: { type: "tool_use", id: "r", name, input: {} },
      },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "input_json_delta", partial_json: first },
      }
    ),
    end: sse(
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "input_json_delta", partial_json: last },
      },
      { type: "content_block_stop", index: 2 },
      { type: "message_delta", delta: { stop_reason: "tool_use" } },
      { type: "message_stop" }
    ),
  },
  {
    type: "cohere" as const,
    execute: executeCohereChat,
    start: sse(
      {
        type: "tool-call-start",
        index: 0,
        delta: { message: { tool_calls: call("") } },
      },
      {
        type: "tool-call-delta",
        index: 0,
        delta: { message: { tool_calls: { function: { arguments: first } } } },
      }
    ),
    end: sse(
      {
        type: "tool-call-delta",
        index: 0,
        delta: { message: { tool_calls: { function: { arguments: last } } } },
      },
      { type: "tool-call-end", index: 0 },
      { type: "message-end", delta: { finish_reason: "TOOL_CALL" } }
    ),
  },
])(
  "streams a decoded result before $type finishes its tool call",
  async ({ type, execute, start, end }) => {
    const onStream = vi.fn();
    const onResponseChunk = vi.fn();
    const model = {
      id: "model",
      name: "model",
      capabilities: { toolUse: true },
    };
    const profile: LlmProfile = {
      id: "profile",
      name: "profile",
      type,
      enabled: true,
      baseUrl: "https://example.test/v1",
      apiKeys: [],
      models: [model],
    };
    const prepared = prepareResultContract(
      {
        profileId: profile.id,
        modelId: model.id,
        messages: [{ role: "user", content: "生成提交信息" }],
        textResult: {
          name: "commit_message",
          field: "message",
          description: "提交信息",
        },
        stream: true,
        onStream,
        onResponseChunk,
      },
      profile,
      model
    );
    expect(prepared.request.tools?.[0].function.name).toBe(name);
    const transport: LlmTransport = {
      async send(request) {
        expect(request.streaming).toBe(true);
        return {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "text/event-stream" },
          body: (async function* () {
            yield new TextEncoder().encode(start);
            expect(onStream.mock.calls.flat().join("")).toBe("feat: 首段");
            expect(
              onResponseChunk.mock.calls
                .map(([chunk]) => chunk.content ?? "")
                .join("")
            ).toBe("feat: 首段");
            yield new TextEncoder().encode(end);
          })(),
        };
      },
    };
    const response = prepared.complete(
      await execute(profile, prepared.request, {
        transport,
        buildHeaders: () => ({}),
        resolveCustomHeaders: () => ({}),
      })
    );
    expect(response.content).toBe(text);
    expect(onStream.mock.calls.flat().join("")).toBe(text);
    expect(
      onResponseChunk.mock.calls.map(([chunk]) => chunk.content ?? "").join("")
    ).toBe(text);
    expect(
      onResponseChunk.mock.calls.every(
        ([chunk]) => !chunk.toolCallDeltas && !chunk.partEvents
      )
    ).toBe(true);
  }
);
