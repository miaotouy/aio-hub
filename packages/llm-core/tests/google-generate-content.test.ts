import { describe, expect, it } from "vitest";
import {
  GoogleGenerateContentStreamDecoder,
  buildGoogleGenerateContentUrl,
  buildGoogleGenerateContentRequest,
  buildGoogleGenerateContentBody,
  parseGoogleGenerateContentResponseValue,
  type LlmRequest,
  type ProviderProfile,
} from "../src";

const developerProfile: ProviderProfile = {
  provider: "gemini",
  baseUrl: "https://generativelanguage.googleapis.com",
  apiKey: "gemini-key",
  headers: { "X-Tenant": "tenant-a" },
};

function createRequest(overrides: Partial<LlmRequest> = {}): LlmRequest {
  return {
    model: "gemini-3-flash",
    messages: [
      { role: "system", content: "Be concise." },
      { role: "user", content: "Hello." },
    ],
    ...overrides,
  };
}

describe("Google GenerateContent provider adapter", () => {
  it.each(["gemini", "vertexai"] as const)(
    "distinguishes explicit thinking off from provider defaults through %s",
    (provider) => {
      const profile = { ...developerProfile, provider };
      for (const model of [
        "gemini-2.5-flash",
        "gemini-2.5-pro",
        "gemini-3-flash",
      ]) {
        const defaultBody = buildGoogleGenerateContentBody(
          profile,
          createRequest({ model })
        );
        expect(defaultBody.generationConfig).toEqual({});
        const offBody = buildGoogleGenerateContentBody(
          profile,
          createRequest({
            model,
            thinkingEnabled: false,
            thinkingBudget: 8192,
            reasoningEffort: "high",
          })
        );
        expect(offBody.generationConfig).toEqual({
          thinkingConfig: { thinkingBudget: 0 },
        });
      }
    }
  );

  it("reports a blocked prompt from a candidate-free SSE event", () => {
    const decoder = new GoogleGenerateContentStreamDecoder();
    const blocked = { promptFeedback: { blockReason: "SAFETY" } };
    const bytes = new TextEncoder().encode(
      `data: ${JSON.stringify(blocked)}\n\n`
    );
    expect(() => decoder.push(bytes)).toThrow(
      "Google GenerateContent blocked: SAFETY"
    );
  });

  it.each(["gemini", "vertexai"] as const)(
    "sends Gemini 4 reasoning effort as thinkingLevel through %s",
    (provider) => {
      const wire = buildGoogleGenerateContentRequest(
        {
          ...developerProfile,
          provider,
          options:
            provider === "vertexai"
              ? {
                  projectId: "test-project",
                  location: "global",
                  apiStyle: "vertex",
                }
              : undefined,
        },
        createRequest({
          model: "gemini-4-argon",
          thinkingEnabled: true,
          reasoningEffort: "medium",
          maxTokens: 65536,
        })
      );

      expect(wire.body).toEqual({
        kind: "json",
        value: expect.objectContaining({
          generationConfig: expect.objectContaining({
            maxOutputTokens: 65536,
            thinkingConfig: {
              includeThoughts: true,
              thinkingLevel: "medium",
            },
          }),
        }),
      });
    }
  );

  it("prefers the dedicated endpoint and replaces every model placeholder", () => {
    const request = createRequest({ model: "gemini-custom" });
    expect(
      buildGoogleGenerateContentUrl(
        {
          ...developerProfile,
          endpoints: {
            chatCompletions: "/legacy/chat",
            geminiGenerateContent:
              "/proxy/{model}/models/{model}:generateContent",
          },
        },
        request
      )
    ).toBe(
      "https://generativelanguage.googleapis.com/proxy/gemini-custom/models/gemini-custom:generateContent?key=gemini-key"
    );

    expect(
      buildGoogleGenerateContentUrl(
        {
          ...developerProfile,
          endpoints: {
            geminiGenerateContent:
              "https://gateway.example.com/{model}:generateContent",
          },
        },
        request
      )
    ).toBe(
      "https://gateway.example.com/gemini-custom:generateContent?key=gemini-key"
    );
  });

  it("builds Developer API multimodal, tools, thinking and extension fields", () => {
    const wire = buildGoogleGenerateContentRequest(
      developerProfile,
      createRequest({
        requestId: "request-1",
        stream: true,
        messages: [
          { role: "system", content: "Be concise." },
          {
            role: "user",
            content: [
              { type: "text", text: "Inspect." },
              {
                type: "audio",
                source: "data:audio/ogg; codecs=opus;base64,AQID",
              },
              {
                type: "image",
                source: {
                  type: "base64",
                  media_type: "image/png",
                  data: "aW1hZ2U=",
                },
              },
            ],
          },
          {
            role: "assistant",
            content: "Previous answer.",
            metadata: {
              geminiReplayParts: [
                { text: "Thought.", thought: true },
                { text: "Previous answer.", thoughtSignature: "sig-1" },
              ],
            },
          },
        ],
        maxTokens: 2048,
        temperature: 0.2,
        topP: 0.8,
        topK: 20,
        stop: "END",
        thinkingEnabled: true,
        reasoningEffort: "high",
        tools: [
          {
            type: "function",
            function: {
              name: "lookup",
              description: "Look up a value",
              parameters: { type: "object" },
            },
          },
        ],
        toolChoice: { type: "function", function: { name: "lookup" } },
        enableCodeExecution: true,
        webSearchEnabled: true,
        safetySettings: [
          { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
        ],
        extensions: { vendorFlag: true },
      })
    );

    expect(wire).toEqual({
      method: "POST",
      url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash:streamGenerateContent?key=gemini-key&alt=sse",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": "gemini-key",
        "X-Request-ID": "request-1",
        "X-Tenant": "tenant-a",
      },
      body: {
        kind: "json",
        value: {
          contents: [
            {
              role: "user",
              parts: [
                { text: "Inspect." },
                { inlineData: { mimeType: "audio/ogg", data: "AQID" } },
                {
                  inlineData: {
                    mimeType: "image/png",
                    data: "aW1hZ2U=",
                  },
                },
              ],
            },
            {
              role: "model",
              parts: [
                { text: "Thought.", thought: true },
                { text: "Previous answer.", thoughtSignature: "sig-1" },
              ],
            },
          ],
          systemInstruction: { parts: [{ text: "Be concise." }] },
          generationConfig: {
            maxOutputTokens: 2048,
            temperature: 0.2,
            topP: 0.8,
            topK: 20,
            stopSequences: ["END"],
            thinkingConfig: {
              includeThoughts: true,
              thinkingLevel: "high",
            },
          },
          tools: [
            {
              functionDeclarations: [
                {
                  name: "lookup",
                  description: "Look up a value",
                  parameters: { type: "object" },
                },
              ],
            },
            { codeExecution: {} },
            { googleSearch: {} },
          ],
          toolConfig: {
            functionCallingConfig: {
              mode: "ANY",
              allowedFunctionNames: ["lookup"],
            },
          },
          safetySettings: [
            { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
            { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "OFF" },
            { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "OFF" },
            { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "OFF" },
            {
              category: "HARM_CATEGORY_CIVIC_INTEGRITY",
              threshold: "BLOCK_NONE",
            },
          ],
          vendorFlag: true,
        },
      },
      streaming: true,
    });
  });

  it("preserves function call IDs and names in a tool result continuation", () => {
    const wire = buildGoogleGenerateContentRequest(
      developerProfile,
      createRequest({
        messages: [
          {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "server-call-1",
                name: "lookup",
                input: { query: "aio" },
              },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool_result",
                toolUseId: "server-call-1",
                name: "lookup",
                content: "AIO Hub",
              },
            ],
          },
        ],
      })
    );

    expect(wire.body).toEqual({
      kind: "json",
      value: expect.objectContaining({
        contents: [
          {
            role: "model",
            parts: [
              {
                functionCall: {
                  id: "server-call-1",
                  name: "lookup",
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
                  id: "server-call-1",
                  name: "lookup",
                  response: { result: "AIO Hub" },
                },
              },
            ],
          },
        ],
      }),
    });
  });

  it("builds the configured Vertex resource path and bearer authorization", () => {
    const wire = buildGoogleGenerateContentRequest(
      {
        provider: "vertexai",
        baseUrl: "https://us-central1-aiplatform.googleapis.com",
        apiKey: "access-token",
        options: {
          apiStyle: "vertex",
          projectId: "aio-project",
          location: "us-central1",
        },
      },
      createRequest({ model: "gemini-2.5-pro" })
    );

    expect(wire.url).toBe(
      "https://us-central1-aiplatform.googleapis.com/v1/projects/aio-project/locations/us-central1/publishers/google/models/gemini-2.5-pro:generateContent"
    );
    expect(wire.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer access-token",
    });
    expect((wire.body as any).value.safetySettings).toBeUndefined();
  });

  it("preserves a Vertex base URL that already contains the resource prefix", () => {
    const wire = buildGoogleGenerateContentRequest(
      {
        provider: "vertexai",
        baseUrl:
          "https://us-central1-aiplatform.googleapis.com/v1/projects/custom-project/locations/europe-west1",
        apiKey: "access-token",
        options: { apiStyle: "vertex", projectId: "ignored-project" },
      },
      createRequest({ model: "gemini-2.5-pro" })
    );
    expect(wire.url).toBe(
      "https://us-central1-aiplatform.googleapis.com/v1/projects/custom-project/locations/europe-west1/publishers/google/models/gemini-2.5-pro:generateContent"
    );
  });

  it("parses thought, tools, media, grounding, detailed usage and replay parts", () => {
    const response = parseGoogleGenerateContentResponseValue({
      candidates: [
        {
          content: {
            parts: [
              { text: "Analyze.", thought: true },
              { text: "Done.", thoughtSignature: "sig-1" },
              { functionCall: { name: "lookup", args: { q: "aio" } } },
              { inlineData: { mimeType: "image/png", data: "aW1hZ2U=" } },
            ],
          },
          finishReason: "STOP",
          groundingMetadata: {
            groundingChunks: [
              { web: { uri: "https://example.com", title: "Example" } },
            ],
            groundingSupports: [
              {
                segment: { startIndex: 0, endIndex: 5 },
                groundingChunkIndices: [0],
              },
            ],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 11,
        candidatesTokenCount: 7,
        totalTokenCount: 18,
        cachedContentTokenCount: 3,
        thoughtsTokenCount: 4,
      },
    });

    expect(response).toEqual(
      expect.objectContaining({
        content: "Done.",
        reasoningContent: "Analyze.",
        finishReason: "stop",
        usage: {
          providerUsageStatus: "reported",
          reportedUsageFields: {
            promptTokenCount: 11,
            candidatesTokenCount: 7,
            totalTokenCount: 18,
            cachedContentTokenCount: 3,
            thoughtsTokenCount: 4,
          },
          promptTokens: 11,
          completionTokens: 7,
          totalTokens: 18,
          promptTokensDetails: { cachedTokens: 3 },
          completionTokensDetails: { reasoningTokens: 4 },
        },
        toolCalls: [
          {
            id: "call_0",
            syntheticId: true,
            type: "function",
            function: { name: "lookup", arguments: '{"q":"aio"}' },
          },
        ],
        images: [
          {
            kind: "inline-base64",
            data: "aW1hZ2U=",
            contentType: "image/png",
          },
        ],
        annotations: [
          {
            type: "url_citation",
            url_citation: {
              start_index: 0,
              end_index: 5,
              url: "https://example.com",
              title: "Example",
            },
          },
        ],
      })
    );
    expect(response.metadata?.geminiParts).toHaveLength(4);
  });

  it("keeps interleaved parts, explicit boundaries and signature-only events", () => {
    const rawParts = [
      [{ text: "A" }, { text: "B", thought: true }, { text: "C" }],
      [{ text: "D" }, { text: "E" }],
      [{ text: "", thoughtSignature: "empty-signature" }],
      [{ text: "F" }],
    ];
    const decoder = new GoogleGenerateContentStreamDecoder();
    const events = rawParts.flatMap((parts, index) =>
      decoder.push(
        new TextEncoder().encode(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: { parts },
                ...(index === rawParts.length - 1
                  ? { finishReason: "STOP" }
                  : {}),
              },
            ],
          })}\n\n`
        )
      )
    );
    events.push(...decoder.finish());

    const replayed: { id: string; type: string; text: string }[] = [];
    const ended = new Set<string>();
    for (const event of events) {
      if (event.type === "part-start")
        replayed.splice(event.index, 0, { ...event.part });
      if (event.type === "part-delta") {
        expect(ended.has(event.partId)).toBe(false);
        replayed.find((part) => part.id === event.partId)!.text += event.delta;
      }
      if (event.type === "part-end") ended.add(event.partId);
    }
    expect(replayed.map(({ type, text }) => [type, text])).toEqual([
      ["text", "A"],
      ["reasoning", "B"],
      ["text", "CD"],
      ["text", "E"],
      ["text", "F"],
    ]);
    expect(ended).toEqual(new Set(replayed.map((part) => part.id)));
    expect(events[events.length - 1]).toMatchObject({
      type: "completed",
      response: {
        parts: replayed,
        content: "ACDEF",
        reasoningContent: "B",
        metadata: { geminiParts: rawParts.flat() },
      },
    });
    expect(
      parseGoogleGenerateContentResponseValue({
        candidates: [{ content: { parts: rawParts[0] } }],
      }).parts
    ).toEqual(
      replayed
        .slice(0, 3)
        .map((part, index) => ({ ...part, text: ["A", "B", "C"][index] }))
    );
  });

  it("preserves managed tool selection when opting into argument streaming", () => {
    const request = createRequest({
      stream: true,
      googleStreamFunctionCallArguments: true,
      toolChoice: { type: "function", function: { name: "lookup" } },
      tools: [
        { type: "function", function: { name: "lookup", parameters: {} } },
      ],
    });
    expect(
      buildGoogleGenerateContentBody(developerProfile, request).toolConfig
    ).toEqual({
      functionCallingConfig: {
        mode: "ANY",
        allowedFunctionNames: ["lookup"],
        streamFunctionCallArguments: true,
      },
    });
  });

  it("joins partial function arguments before emitting a replayable call", () => {
    const decoder = new GoogleGenerateContentStreamDecoder(true);
    const send = (part: unknown, finishReason?: string) =>
      decoder.push(
        new TextEncoder().encode(
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [part] }, finishReason }],
          })}\n\n`
        )
      );
    const first = send({
      thoughtSignature: "signed-call",
      functionCall: {
        id: "call-1",
        name: "lookup",
        partialArgs: [
          { jsonPath: "$.items[0]['query.name']", stringValue: "ai" },
        ],
        willContinue: true,
      },
    });
    expect(first).not.toContainEqual(
      expect.objectContaining({ type: "tool-call" })
    );
    expect(first).toContainEqual({
      type: "tool-call-delta",
      delta: {
        id: "call-1",
        index: 0,
        name: "lookup",
        argumentPreview: "$.items[0]['query.name']: ai",
        fields: { items: [{ "query.name": "ai" }] },
        activeField: "items",
      },
    });
    const last = send(
      {
        functionCall: {
          id: "call-1",
          partialArgs: [
            { jsonPath: "$.items[0]['query.name']", stringValue: "ohub" },
            { jsonPath: "$.items[0].exact", boolValue: false },
          ],
          willContinue: false,
        },
      },
      "STOP"
    );
    expect(last).toContainEqual({
      type: "tool-call-delta",
      delta: expect.objectContaining({
        index: 0,
        argumentPreview: "ohub\n$.items[0].exact: false",
        fields: { items: [{ "query.name": "aiohub", exact: false }] },
      }),
    });
    const args = { items: [{ "query.name": "aiohub", exact: false }] };
    expect(decoder.finish()).toEqual([
      {
        type: "tool-call",
        toolCall: {
          id: "call-1",
          previewIndex: 0,
          type: "function",
          function: { name: "lookup", arguments: JSON.stringify(args) },
        },
      },
      {
        type: "completed",
        response: expect.objectContaining({
          metadata: {
            geminiParts: [
              {
                thoughtSignature: "signed-call",
                functionCall: { id: "call-1", name: "lookup", args },
              },
            ],
          },
        }),
      },
    ]);
  });

  it("keeps partial text without replaying calls after a token limit", () => {
    const text = { text: "partial" };
    const value = {
      candidates: [
        {
          content: {
            parts: [
              text,
              {
                thoughtSignature: "signed-call",
                functionCall: { name: "lookup", args: { q: "aio" } },
              },
            ],
          },
          finishReason: "MAX_TOKENS",
        },
      ],
    };
    const expected = {
      content: "partial",
      finishReason: "max_tokens",
      metadata: { geminiParts: [text] },
    };
    const response = parseGoogleGenerateContentResponseValue(value);
    expect(response).toMatchObject(expected);
    expect(response.toolCalls).toBeUndefined();

    const decoder = new GoogleGenerateContentStreamDecoder();
    decoder.push(
      new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`)
    );
    expect(decoder.finish()).toEqual([
      expect.objectContaining({
        type: "completed",
        response: expect.objectContaining(expected),
      }),
    ]);
  });

  it("decodes byte-split SSE thought, text, tools and usage", () => {
    const values = [
      {
        candidates: [
          {
            content: { parts: [{ text: "分析", thought: true }] },
          },
        ],
      },
      {
        candidates: [
          {
            content: {
              parts: [
                { text: "结果", thoughtSignature: "sig-1" },
                {
                  functionCall: {
                    id: "server-call-2",
                    name: "lookup",
                    args: { q: "aio" },
                  },
                },
              ],
            },
            finishReason: "STOP",
          },
        ],
      },
      {
        usageMetadata: {
          promptTokenCount: 5,
          candidatesTokenCount: 3,
          totalTokenCount: 8,
        },
      },
    ];
    const fixture = values
      .map(
        (value, index) =>
          `data: ${JSON.stringify(value)}${index ? "\r\n\r\n" : "\n\n"}`
      )
      .join("");
    const decoder = new GoogleGenerateContentStreamDecoder();
    const events = [];
    for (const byte of new TextEncoder().encode(fixture)) {
      events.push(...decoder.push(new Uint8Array([byte])));
    }
    events.push(...decoder.finish());

    expect(events.filter((event) => !event.type.startsWith("part-"))).toEqual([
      { type: "reasoning-delta", delta: "分析" },
      { type: "text-delta", delta: "结果" },
      { type: "tool-output" },
      {
        type: "usage",
        usage: {
          providerUsageStatus: "reported",
          reportedUsageFields: {
            promptTokenCount: 5,
            candidatesTokenCount: 3,
            totalTokenCount: 8,
          },
          promptTokens: 5,
          completionTokens: 3,
          totalTokens: 8,
        },
      },
      {
        type: "tool-call",
        toolCall: {
          id: "server-call-2",
          type: "function",
          function: { name: "lookup", arguments: '{"q":"aio"}' },
        },
      },
      {
        type: "completed",
        response: {
          content: "结果",
          reasoningContent: "分析",
          parts: [
            { id: "part-0", type: "reasoning", text: "分析" },
            { id: "part-1", type: "text", text: "结果" },
          ],
          finishReason: "stop",
          usage: {
            providerUsageStatus: "reported",
            reportedUsageFields: {
              promptTokenCount: 5,
              candidatesTokenCount: 3,
              totalTokenCount: 8,
            },
            promptTokens: 5,
            completionTokens: 3,
            totalTokens: 8,
          },
          toolCalls: [
            {
              id: "server-call-2",
              type: "function",
              function: { name: "lookup", arguments: '{"q":"aio"}' },
            },
          ],
          metadata: {
            geminiParts: [
              { text: "分析", thought: true },
              { text: "结果", thoughtSignature: "sig-1" },
              {
                functionCall: {
                  id: "server-call-2",
                  name: "lookup",
                  args: { q: "aio" },
                },
              },
            ],
          },
        },
      },
    ]);
  });
});
