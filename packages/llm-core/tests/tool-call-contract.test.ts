import { describe, expect, it } from "vitest";
import {
  buildAnthropicMessagesRequest,
  buildCohereChatRequest,
  buildGoogleGenerateContentRequest,
  buildOpenAiCompatibleRequest,
  buildOpenAiResponsesRequest,
  type LlmRequest,
  type ProviderProfile,
} from "../src";
import { TOOL_CALL_CONTRACT_FIXTURE } from "../src/testing/transport-contract";

const { definition, call, toolUse, toolResult } = TOOL_CALL_CONTRACT_FIXTURE;

const messages: LlmRequest["messages"] = [
  { role: "assistant", content: [toolUse] },
  { role: "tool", content: [toolResult] },
];

function buildRequest(model: string): LlmRequest {
  return { model, messages, tools: [definition] };
}

function jsonBody(request: ReturnType<typeof buildOpenAiCompatibleRequest>) {
  if (request.body?.kind !== "json") {
    throw new Error("Expected JSON wire body");
  }
  return request.body.value as Record<string, any>;
}

describe("cross-provider tool call contract fixture", () => {
  it("sends every legacy grouped result to Chat and Responses with a matching ID", () => {
    const request = {
      model: "gpt-contract",
      messages: [
        {
          role: "assistant",
          content: [
            { ...toolUse, id: "call_aio_1" },
            { ...toolUse, id: "" },
          ],
        },
        {
          role: "tool",
          content: [
            { ...toolResult, toolUseId: "call_aio_1", content: "first" },
            { ...toolResult, toolUseId: "", content: "second" },
          ],
        },
      ],
    } satisfies LlmRequest;
    const profile = { provider: "openai", baseUrl: "https://api.example.com" };
    const chat = jsonBody(buildOpenAiCompatibleRequest(profile, request));
    const ids = chat.messages[0].tool_calls.map(
      (item: { id: string }) => item.id
    );
    expect(ids[0]).toBe("call_aio_1");
    expect(ids[1]).toBeTruthy();
    expect(ids[1]).not.toBe(ids[0]);
    expect(chat.messages.slice(1)).toEqual([
      { role: "tool", tool_call_id: ids[0], content: "first" },
      { role: "tool", tool_call_id: ids[1], content: "second" },
    ]);
    const responses = jsonBody(buildOpenAiResponsesRequest(profile, request));
    expect(
      responses.input.map((item: { call_id: string }) => item.call_id)
    ).toEqual([...ids, ...ids]);
    expect(
      responses.input.slice(2).map((item: { output: string }) => item.output)
    ).toEqual(["first", "second"]);
  });

  it("encodes legacy Chat tool messages as native Anthropic and Gemini results", () => {
    const request = {
      model: "test-model",
      messages: [
        {
          role: "assistant",
          content: [toolUse, { ...toolUse, id: "other", name: "search" }],
        },
        { role: "tool", content: "first", toolCallId: toolUse.id },
        { role: "tool", content: "second", toolCallId: "other" },
      ],
    } satisfies LlmRequest;
    const profile = { provider: "test", baseUrl: "https://api.example.com" };
    const anthropic = jsonBody(buildAnthropicMessagesRequest(profile, request));
    const gemini = jsonBody(
      buildGoogleGenerateContentRequest(profile, request)
    );
    expect(anthropic.messages.slice(1)).toEqual([
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: toolUse.id, content: "first" },
          { type: "tool_result", tool_use_id: "other", content: "second" },
        ],
      },
    ]);
    expect(gemini.contents.slice(1)).toEqual([
      {
        role: "user",
        parts: [
          {
            functionResponse: {
              id: toolUse.id,
              name: toolUse.name,
              response: { result: "first" },
            },
          },
          {
            functionResponse: {
              id: "other",
              name: "search",
              response: { result: "second" },
            },
          },
        ],
      },
    ]);
  });

  it("preserves the canonical declaration and replay identifiers across provider encoders", () => {
    const openAi = jsonBody(
      buildOpenAiCompatibleRequest(
        {
          provider: "openai-compatible",
          baseUrl: "https://api.example.com",
        },
        buildRequest("gpt-contract")
      )
    );
    expect(openAi.tools).toEqual([definition]);
    expect(openAi.messages).toEqual([
      {
        role: "assistant",
        content: null,
        tool_calls: [call],
      },
      {
        role: "tool",
        tool_call_id: toolResult.toolUseId,
        content: JSON.stringify(toolResult.content),
      },
    ]);

    const anthropic = jsonBody(
      buildAnthropicMessagesRequest(
        {
          provider: "claude",
          baseUrl: "https://api.anthropic.com",
        },
        buildRequest("claude-contract")
      )
    );
    expect(anthropic.tools).toEqual([
      {
        type: "custom",
        name: definition.function.name,
        description: definition.function.description,
        input_schema: definition.function.parameters,
      },
    ]);
    expect(anthropic.messages).toEqual([
      {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: call.id,
            name: call.function.name,
            input: { query: "aio" },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: toolResult.toolUseId,
            content: toolResult.content,
          },
        ],
      },
    ]);

    const gemini = jsonBody(
      buildGoogleGenerateContentRequest(
        {
          provider: "gemini",
          baseUrl: "https://generativelanguage.googleapis.com",
        },
        buildRequest("gemini-contract")
      )
    );
    expect(gemini.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: definition.function.name,
            description: definition.function.description,
            parameters: definition.function.parameters,
          },
        ],
      },
    ]);
    expect(gemini.contents).toEqual([
      {
        role: "model",
        parts: [
          {
            functionCall: {
              id: call.id,
              name: call.function.name,
              args: { query: "aio" },
            },
          },
        ],
      },
      {
        role: "user",
        parts: [
          {
            functionResponse: {
              id: toolResult.toolUseId,
              name: toolResult.name,
              response: { result: JSON.stringify(toolResult.content) },
            },
          },
        ],
      },
    ]);

    const cohere = jsonBody(
      buildCohereChatRequest(
        {
          provider: "cohere",
          baseUrl: "https://api.cohere.com",
        } satisfies ProviderProfile,
        buildRequest("command-contract")
      ) as ReturnType<typeof buildOpenAiCompatibleRequest>
    );
    expect(cohere.tools).toEqual([
      {
        type: "function",
        function: definition.function,
      },
    ]);
    expect(cohere.messages).toEqual([
      {
        role: "assistant",
        tool_calls: [call],
      },
      {
        role: "tool",
        tool_call_id: toolResult.toolUseId,
        content: [
          {
            type: "document",
            document: { data: toolResult.content },
          },
        ],
      },
    ]);
  });
});
