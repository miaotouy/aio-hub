// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  send: vi.fn(async () => ({ content: "transcript" })),
  base64: vi.fn(),
}));
vi.mock("@/platform/core/capabilities", () => ({
  getHostCapability: () => ({ available: true }),
}));
vi.mock("@/composables/useLlmRequest", () => ({
  useLlmRequest: () => ({
    sendRequest: mocks.send,
    getNetworkStrategy: () => "native",
  }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({
    getProfileById: () => ({
      models: [{ id: "asr", capabilities: { asr: true } }],
    }),
  }),
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: {
    getAssetBasePath: async () => "C:/fixture",
    getAssetBase64: mocks.base64,
  },
}));
vi.mock("@/composables/useFFmpeg", () => ({
  useFFmpeg: () => ({ activeFfmpegPath: { value: "" } }),
}));
vi.mock("@/platform/native/fs", () => ({
  stat: async () => ({ size: 20 * 1024 * 1024 }),
}));
vi.mock("@/platform/native/core", () => ({ invoke: vi.fn() }));
vi.mock("@/platform/native/events", () => ({ listen: vi.fn() }));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ info: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/utils/modelIdUtils", () => ({
  parseModelCombo: () => ["p", "asr"],
}));
import { DEFAULT_TRANSCRIPTION_CONFIG } from "../../../shared/transcription/defaults";
import { AudioTranscriptionEngine } from "../engines/audio.engine";
// Long audio must remain a native file upload even when the saved channel selects native networking.
it("submits desktop STT assets by file reference without base64 expansion in the renderer", async () => {
  const response = await new AudioTranscriptionEngine().execute({
    task: {
      id: "t",
      assetId: "a",
      path: "clip.wav",
      filename: "clip.wav",
      mimeType: "audio/wav",
    },
    config: {
      ...structuredClone(DEFAULT_TRANSCRIPTION_CONFIG),
      modelIdentifier: "p::asr",
      customPrompt: "transcribe {filename}",
      audio: {
        ...DEFAULT_TRANSCRIPTION_CONFIG.audio,
        customPrompt: "",
        modelIdentifier: "",
      },
    },
  } as never);
  expect(mocks.send).toHaveBeenCalledWith(
    expect.objectContaining({
      profileId: "p",
      modelId: "asr",
      transcriptionInput: {
        audio: {
          kind: "local-file",
          path: "C:/fixture/clip.wav",
          mediaType: "audio/wav",
          filename: "clip.wav",
        },
        prompt: "transcribe clip.wav",
      },
      hasLocalFile: true,
    })
  );
  expect(mocks.base64).not.toHaveBeenCalled();
  expect(response).toMatchObject({ text: "transcript" });
});
