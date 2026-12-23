// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { executeOpenAiResponses } from "../responses-executor";
import { prepareResultContract } from "../../../text-result";
import type { LlmRequestOptions } from "../../../types";
import type { LlmProfile } from "../../../../types/llm-profiles";
import type { ChatAdapterPorts } from "../../../execution/chatAdapterPorts";

const model = {
  id: "gpt-6.3-astra",
  name: "Astra",
  capabilities: { video: true, toolUse: true },
};
const profile: LlmProfile = {
  id: "gateway",
  name: "Gateway",
  enabled: true,
  type: "openai-responses",
  baseUrl: "https://example.invalid/v1",
  apiKeys: [],
  models: [model],
};
const options: LlmRequestOptions = {
  modelId: model.id,
  profileId: profile.id,
  messages: [
    {
      role: "user",
      content: [
        {
          type: "video",
          source: {
            type: "video_asset",
            assetId: "private-id",
            mimeType: "video/mp4",
          },
        },
        { type: "text", text: "Describe the clip" },
      ],
    },
  ],
};
const metadata = {
  type: "video_metadata_call",
  execution: "client",
  video_id: "video_1",
  call_id: "meta",
};
const read = {
  type: "video_read_call",
  id: "vrc1",
  status: "completed",
  video_id: "video_1",
  call_id: "clip",
  start_seconds: 0,
  end_seconds: 1,
  modalities: ["frames"],
  frames: { fps: 1 },
  compression: 0.05,
};
const reasoning = {
  type: "reasoning",
  encrypted_content: "opaque",
  summary: [],
};
const answer = {
  type: "message",
  role: "assistant",
  content: [{ type: "output_text", text: "Answer" }],
};
function fixture(outputs: unknown[][]) {
  const reader = {
    metadata: {
      width: 640,
      height: 480,
      source_fps: 24,
      duration_seconds: 5,
      has_audio: false,
    },
    read: vi.fn(async () => ({
      frames: [
        { timestamp_seconds: 0, image_url: "data:image/jpeg;base64,AA==" },
      ],
    })),
    dispose: vi.fn(async () => {}),
  };
  const openVideo = vi.fn(async () => reader);
  const requests: Record<string, unknown>[] = [];
  const ports: ChatAdapterPorts = {
    openVideo,
    resolveCustomHeaders: () => ({}),
    transport: {
      async send(wire) {
        if (wire.body?.kind !== "json") throw new Error("expected JSON");
        const output = outputs[requests.length];
        requests.push(wire.body.value as Record<string, unknown>);
        const response = {
          id: `resp_${requests.length}`,
          status: "completed",
          output,
          usage: {
            input_tokens: 10,
            output_tokens: 2,
            input_tokens_details: {
              cache_write_tokens: 4,
              cache_write_tokens_details: {
                ttl_30m_tokens: 1,
                ttl_12h_tokens: 3,
              },
            },
          },
        };
        const data = wire.streaming
          ? `data: ${JSON.stringify({ type: "response.completed", response })}\n\n`
          : JSON.stringify(response);
        return {
          status: 200,
          statusText: "OK",
          headers: {},
          body: (async function* () {
            yield new TextEncoder().encode(data);
          })(),
        };
      },
    },
  };
  return { ports, reader, openVideo, requests };
}

it("replays encrypted reasoning, ordered video reads and compression in a streamed stateless turn", async () => {
  const { ports, reader, openVideo, requests } = fixture([
    [reasoning, metadata],
    [read],
    [answer],
  ]);
  const onMessagePart = vi.fn();
  const result = await executeOpenAiResponses(
    profile,
    {
      ...options,
      stream: true,
      onMessagePart,
      tools: [
        { type: "function", function: { name: "search", parameters: {} } },
      ],
    },
    ports
  );
  expect(requests[0]).toMatchObject({
    store: false,
    include: ["reasoning.encrypted_content"],
    tools: [
      { type: "function", name: "search" },
      { type: "video_read", execution: "client" },
    ],
  });
  const first = [
    {
      role: "user",
      content: [
        {
          type: "input_video_reference",
          execution: "client",
          video_id: "video_1",
        },
        { type: "input_text", text: "Describe the clip" },
      ],
    },
  ];
  expect(requests[0].input).toEqual(first);
  expect(requests[2].input).toEqual([
    ...first,
    reasoning,
    metadata,
    {
      type: "video_metadata_call_output",
      execution: "client",
      call_id: "meta",
      output: reader.metadata,
    },
    { ...read, execution: "client" },
    {
      type: "video_read_call_output",
      execution: "client",
      call_id: "clip",
      status: "completed",
      output: await reader.read.mock.results[0].value,
    },
  ]);
  expect(openVideo).toHaveBeenCalledOnce();
  expect(reader.dispose).toHaveBeenCalledOnce();
  expect(result.content).toBe("Answer");
  expect(result.usage?.totalTokens).toBe(36);
  expect(result.usage?.promptTokensDetails).toMatchObject({
    cacheWriteTokens: 12,
    cacheWrite30mTokens: 3,
    cacheWrite12hTokens: 9,
  });
  expect(onMessagePart).toHaveBeenCalled();
});

it("chains stored responses with only the ordered results and keeps video reads available to transcription", async () => {
  const { ports, requests } = fixture([[metadata, read], [answer]]);
  const { request } = prepareResultContract(
    {
      ...options,
      store: true,
      textResult: {
        name: "transcription",
        field: "text",
        description: "Transcript",
      },
    },
    profile,
    model
  );
  await executeOpenAiResponses(profile, request, ports);
  expect(requests[0].text).toMatchObject({ format: { type: "json_schema" } });
  expect(requests[1]).toMatchObject({
    previous_response_id: "resp_1",
    input: [{ call_id: "meta" }, { call_id: "clip" }],
  });
});

it("rejects unbound video IDs before touching local media", async () => {
  const { ports, openVideo } = fixture([[{ ...read, video_id: "private-id" }]]);
  await expect(executeOpenAiResponses(profile, options, ports)).rejects.toThrow(
    /视频引用/
  );
  expect(openVideo).not.toHaveBeenCalled();
});
