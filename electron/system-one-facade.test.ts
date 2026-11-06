// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import type { LlmProfile } from "../src/types/llm-profiles";
const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  probe: vi.fn(),
  legacy: vi.fn(),
  transport: vi.fn(),
}));
vi.mock("../src/platform/core/capabilities", () => ({
  getHostCapability: () => ({ available: true }),
}));
vi.mock("../src/services/desktop-channel-client", () => ({
  createDesktopChannelClient: () => ({
    sendRequest: mocks.send,
    sendProbeRequest: mocks.probe,
  }),
}));
vi.mock("../src/llm-apis/channel-execution", () => ({
  executeConfiguredChannel: mocks.legacy,
}));
vi.mock("../src/llm-apis/transports/desktop", () => ({
  desktopLlmTransport: { send: mocks.transport },
}));
vi.mock(
  "../src/views/Settings/llm-service/config/customHeadersPresets",
  () => ({ resolveCustomHeaders: () => ({}) })
);
import {
  callDecisionApi,
  callTypeSafeSystemOneApi,
} from "../src/llm-apis/system-one-core";
const profile = (): LlmProfile => ({
  id: "p",
  name: "fixture",
  type: "typesafe",
  baseUrl: "https://stale.invalid",
  apiKeys: ["renderer-secret"],
  enabled: true,
  models: [{ id: "m", name: "m" }],
});
const request = {
  model: "m",
  state: { intent: "fixture" },
  questions: {
    reachable: { type: "noul" as const, instructions: "Reachable?" },
  },
};
const result = {
  model: "m",
  answers: { reachable: { type: "noul", noul: 0.9 } },
  usage: { inputTokens: 3, outputTokens: 2 },
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.send.mockResolvedValue({
    content: "decision",
    decision: result,
    channelExecution: {
      operation: "decision",
      actual: { profileId: "p", modelId: "m" },
    },
  });
  mocks.probe.mockResolvedValue({ content: "decision", decision: result });
});
it("submits a saved virtual binding without renderer channel policy and retains execution attribution", async () => {
  const source = { ...profile(), type: "virtual" as const };
  const response = await callDecisionApi(source, request);
  expect(response).toMatchObject({
    ...result,
    channelExecution: {
      operation: "decision",
      actual: { profileId: "p", modelId: "m" },
    },
  });
  expect(mocks.send.mock.calls[0][0]).toMatchObject({
    profileId: "p",
    modelId: "m",
    decisionInput: { state: request.state, questions: request.questions },
  });
  expect(JSON.stringify(mocks.send.mock.calls)).not.toContain(
    "renderer-secret"
  );
  expect(mocks.probe).not.toHaveBeenCalled();
  expect(mocks.legacy).not.toHaveBeenCalled();
  expect(mocks.transport).not.toHaveBeenCalled();
});
it("prepares explicit TypeSafe and key overrides as an isolated physical draft", async () => {
  const source = profile();
  source.type = "openrouter";
  await callTypeSafeSystemOneApi(source, { ...request, apiKey: "draft-key" });
  const [draft, input] = mocks.probe.mock.calls[0];
  expect(draft).toMatchObject({
    apiKeys: ["draft-key"],
    models: [
      {
        id: "m",
        routing: {
          bindings: { decision: { adapterId: "typesafe-system-one" } },
        },
      },
    ],
  });
  expect(input).not.toHaveProperty("apiKey");
  expect(input).toMatchObject({
    decisionInput: { questions: request.questions },
  });
  expect(source.apiKeys).toEqual(["renderer-secret"]);
  expect(source.models[0].routing).toBeUndefined();
  expect(mocks.send).not.toHaveBeenCalled();
});
it("rejects a virtual override and a missing structured answer instead of returning a usable assessment", async () => {
  await expect(
    callDecisionApi(
      { ...profile(), type: "virtual" },
      { ...request, apiKey: "fixture" }
    )
  ).rejects.toThrow("成员渠道");
  mocks.send.mockResolvedValueOnce({ content: "unstructured text" });
  await expect(callDecisionApi(profile(), request)).rejects.toThrow(
    "未返回结构化结果"
  );
  expect(mocks.probe).not.toHaveBeenCalled();
});
