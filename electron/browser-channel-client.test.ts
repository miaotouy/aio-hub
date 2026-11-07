// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import type { LlmProfile } from "../src/types/llm-profiles";
import { LlmApiError } from "../src/llm-apis/errors";
const mocks = vi.hoisted(() => ({
  profiles: [] as LlmProfile[],
  send: vi.fn(),
  pick: vi.fn((profile: LlmProfile) => profile.apiKeys[0]),
  success: vi.fn(),
  failure: vi.fn(),
}));
vi.mock("../src/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ profiles: { value: mocks.profiles } }),
}));
vi.mock("../src/composables/useLlmKeyManager", () => ({
  useLlmKeyManager: () => ({
    pickKey: mocks.pick,
    reportSuccess: mocks.success,
    reportFailure: mocks.failure,
  }),
}));
vi.mock("../src/llm-apis/adapters", () => ({
  adapters: { "openai-compatible": { chat: mocks.send } },
}));
vi.mock("../src/llm-apis/common", () => ({ fetchWithTimeout: vi.fn() }));
vi.mock("../src/utils/logger", () => ({
  createModuleLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock("../src/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn(), warn: vi.fn() }),
}));
vi.mock("../src/tools/vcp-connector/stores/vcpConnectorStore", () => ({
  useVcpStore: () => ({ config: { wsUrl: "" } }),
}));
vi.mock("../src/tools/llm-inspector/core/hookRegistry", () => ({
  inspectorHookRegistry: { shouldCaptureInternal: () => false },
}));
import { createBrowserChannelClient } from "../src/services/browser-channel-client";
// Browser virtual requests must resolve locally and preserve the same member/key fallback contract.
it("executes browser virtual fallback with local candidates and selected member keys", async () => {
  const members: LlmProfile[] = ["primary", "backup"].map((id) => ({
    id,
    name: id,
    type: "openai-compatible",
    enabled: true,
    baseUrl: "https://fixture.invalid",
    apiKeys: [id + "-key"],
    models: [{ id: "m", name: "m", capabilities: { chat: true } }],
  }));
  mocks.profiles = [
    {
      id: "logical",
      name: "logical",
      type: "virtual",
      enabled: true,
      baseUrl: "",
      apiKeys: [],
      virtualChannel: {
        mode: "failover",
        members: members.map((v) => v.id),
        maxAttempts: 2,
        totalTimeoutMs: 3000,
      },
      models: [
        {
          id: "logical-m",
          name: "logical-m",
          virtualBindings: {
            chat: members.map((v) => ({ profileId: v.id, modelId: "m" })),
          },
        },
      ],
    },
    ...members,
  ];
  mocks.send
    .mockRejectedValueOnce(new LlmApiError("busy", 503, ""))
    .mockResolvedValueOnce({ content: "from backup" });
  await expect(
    createBrowserChannelClient().sendRequest({
      profileId: "logical",
      modelId: "logical-m",
      messages: [{ role: "user", content: "fixture" }],
    })
  ).resolves.toMatchObject({
    content: "from backup",
    channelExecution: {
      actual: { profileId: "backup" },
      attempts: [
        { profileId: "primary", status: "error" },
        { profileId: "backup", status: "success" },
      ],
    },
  });
  expect(mocks.send.mock.calls.map(([profile]) => profile.apiKeys)).toEqual([
    ["primary-key"],
    ["backup-key"],
  ]);
  expect(mocks.success).toHaveBeenCalledWith("backup", "backup-key");
});
