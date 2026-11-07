// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { callOpenAiTranscriptionApi } from "../adapters/openai/transcription";
import { desktopLlmTransport } from "../transports/desktop";
afterEach(() => vi.restoreAllMocks());
// The browser/mobile adapter and Worker must share multipart mapping and optional transcript metadata.
it("keeps direct transcription on the shared multipart protocol", async () => {
  const send = vi
    .spyOn(desktopLlmTransport, "send")
    .mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: {},
      body: bytes(),
    });
  const response = await callOpenAiTranscriptionApi(
    {
      id: "p",
      name: "fixture",
      type: "audiocpp",
      baseUrl: "https://fixture.invalid",
      enabled: true,
      apiKeys: ["fixture-key"],
      models: [],
      customEndpoints: {
        audioTranscriptions: "https://fixture.invalid/custom-transcriptions",
      },
    },
    {
      modelId: "asr",
      audio: {
        kind: "bytes",
        data: new TextEncoder().encode("RIFF"),
        mediaType: "audio/wav",
        filename: "clip.wav",
      },
      language: "zh",
      prompt: "terms",
      requestId: "business",
    }
  );
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    url: "https://fixture.invalid/custom-transcriptions",
    body: {
      kind: "multipart",
      parts: expect.arrayContaining([
        { name: "model", body: { kind: "text", value: "asr" } },
        {
          name: "file",
          filename: "clip.wav",
          contentType: "audio/wav",
          body: { kind: "bytes", value: new TextEncoder().encode("RIFF") },
        },
      ]),
    },
  });
  expect(response).toMatchObject({
    text: "transcript",
    language: "zh",
    duration: 1,
    segments: [{ text: "transcript" }],
  });
});
async function* bytes() {
  yield new TextEncoder().encode(
    JSON.stringify({
      text: "transcript",
      language: "zh",
      duration: 1,
      segments: [{ start: 0, end: 1, text: "transcript" }],
    })
  );
}
