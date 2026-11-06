// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import type { LlmRequestOptions } from "../src/llm-apis/types";
const mocks = vi.hoisted(() => ({
  available: true,
  background: vi.fn(),
  legacy: vi.fn(),
  createLegacy: vi.fn(),
  keys: vi.fn(),
}));
vi.mock("../src/platform/core/capabilities", () => ({
  getHostCapability: () => ({ available: mocks.available }),
}));
vi.mock("../src/services/desktop-channel-client", () => ({
  createDesktopChannelClient: () => ({ sendRequest: mocks.background }),
}));
vi.mock("../src/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({
    profiles: {
      value: [
        {
          id: "p",
          type: "openai-compatible",
          models: [
            { id: "m" },
            { id: "image", capabilities: { imageGeneration: true } },
            { id: "audio", capabilities: { audioGeneration: true } },
            { id: "video", capabilities: { videoGeneration: true } },
            { id: "music", capabilities: { musicGeneration: true } },
          ],
        },
      ],
    },
  }),
}));
vi.mock("../src/composables/useLlmKeyManager", () => ({
  useLlmKeyManager: mocks.keys,
}));
vi.mock("../src/utils/logger", () => ({ createModuleLogger: () => ({}) }));
vi.mock("../src/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({}),
}));
vi.mock("../src/llm-apis/common", () => ({ fetchWithTimeout: vi.fn() }));
vi.mock("../src/llm-apis/adapters", () => ({ adapters: {} }));
vi.mock("../src/tools/llm-inspector/core/hookRegistry", () => ({
  inspectorHookRegistry: { shouldCaptureInternal: () => true },
}));
vi.mock("../src/tools/vcp-connector/stores/vcpConnectorStore", () => ({
  useVcpStore: () => ({ config: { wsUrl: "" } }),
}));
vi.mock("../src/llm-apis/execution/modelRequestExecutor", () => ({
  createModelRequestExecutor: mocks.createLegacy,
}));
vi.mock("../src/services/background-js-runtime-bridge", () => ({
  resolveBackgroundChannelCandidates: vi.fn(),
}));
import { useLlmRequest } from "../src/composables/useLlmRequest";
const request: LlmRequestOptions = {
  profileId: "p",
  modelId: "m",
  messages: [{ role: "user", content: "hello" }],
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.available = true;
  mocks.createLegacy.mockReturnValue({ sendRequest: mocks.legacy });
});

// Desktop routing must use the owner even with explicit keys/capture enabled, and propagate owner failures as-is.
it("routes desktop chat through the owner without initializing renderer execution", async () => {
  const facade = useLlmRequest(),
    failure = Object.assign(Error("worker changed"), {
      code: "TASK_OWNER_CHANGED",
    });
  mocks.background.mockRejectedValueOnce(failure);
  const options = { ...request, apiKey: "fixture", requestCapture: vi.fn() };
  await expect(facade.sendRequest(options)).rejects.toBe(failure);
  expect(mocks.background).toHaveBeenCalledWith(options);
  expect(mocks.createLegacy).not.toHaveBeenCalled();
  expect(mocks.keys).not.toHaveBeenCalled();
});

it("keeps browser consumers on their existing adapter", async () => {
  const facade = useLlmRequest();
  mocks.available = false;
  await facade.sendRequest({
    ...request,
    prompt: "draw",
    modelId: "music",
  });
  mocks.available = false;
  await facade.sendRequest(request);
  expect(mocks.legacy).toHaveBeenCalledTimes(2);
  expect(mocks.createLegacy).toHaveBeenCalledOnce();
  expect(mocks.background).not.toHaveBeenCalled();
});

it.each(["image", "audio", "video", "music"])(
  "routes desktop %s generation and references through the task owner",
  async (modelId) => {
    const options = {
      ...request,
      modelId,
      prompt: "generate",
      inputAttachments: [{ type: "image" as const, b64: "aW1hZ2U=" }],
    };
    await useLlmRequest().sendRequest(options);
    expect(mocks.background).toHaveBeenCalledWith(options);
    expect(mocks.createLegacy).not.toHaveBeenCalled();
  }
);

it("routes desktop rerank through the same task client as chat", async () => {
  const facade = useLlmRequest(),
    response = {
      content: "ranked",
      rerank: { results: [{ index: 0, relevanceScore: 0.8 }] },
    };
  mocks.background.mockResolvedValueOnce(response);
  const options = {
    ...request,
    rerankQuery: "query",
    rerankDocuments: ["document"],
  };
  await expect(facade.sendRequest(options)).resolves.toBe(response);
  expect(mocks.background).toHaveBeenCalledWith(options);
  expect(mocks.createLegacy).not.toHaveBeenCalled();
});

it("routes dedicated transcription to the desktop owner", async () => {
  const facade = useLlmRequest();
  const options = {
    profileId: "p",
    modelId: "m",
    transcriptionInput: {
      audio: { kind: "base64" as const, data: "UklGRg==" },
    },
  };
  await facade.sendRequest(options);
  expect(mocks.background).toHaveBeenCalledWith(options);
  expect(mocks.createLegacy).not.toHaveBeenCalled();
});

it("routes message-free structured decisions to the desktop owner", async () => {
  const facade = useLlmRequest();
  const options = {
    profileId: "p",
    modelId: "m",
    decisionInput: {
      state: "fixture",
      questions: {
        reachable: { type: "noul" as const, instructions: "Reachable?" },
      },
    },
  };
  await facade.sendRequest(options);
  expect(mocks.background).toHaveBeenCalledWith(options);
  expect(mocks.createLegacy).not.toHaveBeenCalled();
});
