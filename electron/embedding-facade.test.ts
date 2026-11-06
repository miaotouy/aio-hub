// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  available: true,
  background: vi.fn(),
  renderer: vi.fn(),
}));
vi.mock("../src/platform/core/capabilities", () => ({
  getHostCapability: () => ({ available: mocks.available }),
}));
vi.mock("../src/services/desktop-channel-client", () => ({
  createDesktopChannelClient: () => ({ sendEmbedding: mocks.background }),
}));
vi.mock("../src/llm-apis/channel-execution", () => ({
  executeConfiguredChannel: vi.fn(),
}));
vi.mock("../src/llm-apis/adapters", () => ({
  adapters: { "openai-compatible": { embedding: mocks.renderer } },
}));
import { callEmbeddingApi } from "../src/llm-apis/embedding";
import type { LlmProfile } from "../src/types/llm-profiles";
const profile: LlmProfile = {
  id: "p",
  name: "fixture",
  enabled: true,
  type: "openai-compatible",
  apiKeys: ["fixture-key"],
  baseUrl: "https://fixture.invalid",
  models: [],
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.available = true;
});

it("submits only saved-channel identity for desktop embeddings and never retries owner failure in renderer", async () => {
  const options = {
    modelId: "unlisted-model",
    input: "probe",
    signal: new AbortController().signal,
    transportObserver: { onResponseStart: vi.fn() },
  };
  const failure = Object.assign(Error("owner replaced"), {
    code: "TASK_OWNER_CHANGED",
  });
  mocks.background.mockRejectedValueOnce(failure);
  await expect(callEmbeddingApi(profile, options)).rejects.toBe(failure);
  expect(mocks.background).toHaveBeenCalledWith("p", options);
  expect(mocks.renderer).not.toHaveBeenCalled();
});

it("keeps browser embeddings on the existing provider adapter", async () => {
  mocks.available = false;
  const response = {
    object: "list",
    data: [],
    model: "m",
    usage: { promptTokens: 0, totalTokens: 0 },
  };
  mocks.renderer.mockResolvedValue(response);
  await expect(
    callEmbeddingApi(profile, { modelId: "m", input: "hello" })
  ).resolves.toBe(response);
  expect(mocks.renderer).toHaveBeenCalledOnce();
  expect(mocks.background).not.toHaveBeenCalled();
});
