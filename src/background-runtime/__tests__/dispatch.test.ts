import { describe, expect, it } from "vitest";
import { createChannelRoutingSnapshot } from "../../llm-apis/execution/channelRoutingSnapshot";
import type { LlmProfile } from "../../types/llm-profiles";
import { dispatchBackgroundRuntimeRequest } from "../dispatch";
import {
  BACKGROUND_RUNTIME_PROTOCOL_VERSION,
  type BackgroundJsRuntimeCandidateRequest,
  type BackgroundJsRuntimeCandidateResponse,
} from "../protocol";

function fixture(): BackgroundJsRuntimeCandidateRequest {
  return {
    profileId: "virtual",
    modelId: "logical",
    operation: "chat",
    profiles: [
      { id: "member", type: "openai", enabled: true, models: [{ id: "chat" }] },
      {
        id: "virtual",
        type: "virtual",
        enabled: true,
        virtualChannel: {
          mode: "failover",
          members: ["member"],
          maxAttempts: 1,
          totalTimeoutMs: 1000,
        },
        models: [
          {
            id: "logical",
            virtualBindings: {
              chat: [{ profileId: "member", modelId: "chat" }],
            },
          },
        ],
      },
    ],
  };
}
const call = (
  payload: unknown,
  method = "channels.resolveCandidates",
  protocolVersion = BACKGROUND_RUNTIME_PROTOCOL_VERSION
) =>
  dispatchBackgroundRuntimeRequest(
    { protocolVersion, id: "request", method, payload },
    { engine: "test" }
  );

describe("background runtime RPC", () => {
  it("projects only routing fields before crossing the Worker boundary", () => {
    const profiles = [
      {
        id: "member",
        name: "Example",
        type: "aggregate-compatible",
        enabled: true,
        baseUrl: "https://example.test",
        apiKeys: ["fixture-key"],
        customHeaders: { Authorization: "fixture-header" },
        options: {
          routingDefaults: { chat: "openai-responses" },
          requestSettings: { credential: "fixture-setting" },
        },
        models: [{ id: "chat", name: "Chat", capabilities: { toolUse: true } }],
      },
    ] as unknown as LlmProfile[];
    expect(
      JSON.parse(JSON.stringify(createChannelRoutingSnapshot(profiles)))
    ).toEqual([
      {
        id: "member",
        type: "aggregate-compatible",
        enabled: true,
        options: { routingDefaults: { chat: "openai-responses" } },
        models: [{ id: "chat", capabilities: { toolUse: true } }],
      },
    ]);
  });

  it("resolves physical and virtual bindings with the same versioned response contract", () => {
    const input = fixture();
    for (const binding of [
      { profileId: "virtual", modelId: "logical" },
      { profileId: "member", modelId: "chat" },
    ]) {
      const response = call({ ...input, ...binding });
      expect(response).toMatchObject({
        protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
        id: "request",
        ok: true,
        result: {
          candidates: [
            {
              profileId: "member",
              modelId: "chat",
              adapterId: "openai-chat-completions",
            },
          ],
        },
      });
    }
  });

  it("uses each submitted configuration snapshot and returns its revision without cross-request state", () => {
    const original = fixture();
    const first = call(original).result as BackgroundJsRuntimeCandidateResponse;
    const updated = structuredClone(original);
    updated.profiles[0].models[0].routing = {
      bindings: { chat: { adapterId: "openai-responses", source: "manual" } },
    };
    const second = call(updated).result as BackgroundJsRuntimeCandidateResponse;
    expect(second.candidates[0].adapterId).toBe("openai-responses");
    expect(second.configurationRevision).not.toBe(first.configurationRevision);
    expect(call(original).result).toEqual(first);
  });

  it.each([
    "disabled",
    "missing-profile",
    "missing-model",
    "duplicate-profile",
  ])("classifies %s bindings and keeps serving subsequent requests", (kind) => {
    const input = fixture();
    if (kind === "disabled") input.profiles[0].enabled = false;
    if (kind === "missing-profile") input.profileId = "missing";
    if (kind === "missing-model") input.modelId = "missing";
    if (kind === "duplicate-profile") input.profiles.push(input.profiles[0]);
    expect(call(input)).toMatchObject({
      ok: false,
      error: {
        code:
          kind === "duplicate-profile"
            ? "INVALID_REQUEST"
            : "CHANNEL_CONFIGURATION_INVALID",
        retryable: false,
      },
    });
    expect(call(fixture()).ok).toBe(true);
    expect(call(null, "runtime.ping")).toMatchObject({
      ok: true,
      result: { pong: true },
    });
  });

  it("rejects malformed payloads and incompatible protocol versions with stable codes", () => {
    expect(call(null)).toMatchObject({
      ok: false,
      error: { code: "INVALID_REQUEST" },
    });
    expect(call({ ...fixture(), operation: "unknown" })).toMatchObject({
      ok: false,
      error: { code: "INVALID_REQUEST" },
    });
    expect(call(fixture(), "channels.resolveCandidates", 99)).toMatchObject({
      ok: false,
      error: { code: "PROTOCOL_VERSION_MISMATCH" },
    });
    expect(call(null, "unknown")).toMatchObject({
      ok: false,
      error: { code: "METHOD_NOT_IMPLEMENTED" },
    });
  });
});
