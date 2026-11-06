import { describe, expect, it } from "vitest";
import { dispatchBackgroundRuntimeRequest } from "../dispatch";

const runtimeInfo = { engine: "test" };

describe("background runtime RPC", () => {
  it("returns configuration errors per request and continues serving candidates and diagnostics", () => {
    const member = {
      id: "member",
      type: "openai",
      enabled: false,
      models: [{ id: "chat" }],
    };
    const profile = {
      id: "virtual",
      type: "virtual",
      enabled: true,
      virtualChannel: {
        mode: "failover",
        members: [member.id],
        maxAttempts: 1,
        totalTimeoutMs: 1000,
      },
      models: [
        {
          id: "logical",
          virtualBindings: {
            chat: [{ profileId: member.id, modelId: "chat" }],
          },
        },
      ],
    };
    const request = {
      id: "invalid",
      method: "channels.resolveCandidates",
      payload: {
        profile,
        profiles: [profile, member],
        modelId: "logical",
        operation: "chat",
      },
    };
    expect(
      dispatchBackgroundRuntimeRequest(request, runtimeInfo)
    ).toMatchObject({
      id: "invalid",
      ok: false,
      error: { code: "ChannelConfigurationError" },
    });
    member.enabled = true;
    expect(
      dispatchBackgroundRuntimeRequest({ ...request, id: "valid" }, runtimeInfo)
    ).toEqual({
      id: "valid",
      ok: true,
      result: [
        {
          profileId: "member",
          modelId: "chat",
          adapterId: "openai-chat-completions",
        },
      ],
    });
    expect(
      dispatchBackgroundRuntimeRequest(
        { id: "ping", method: "runtime.ping", payload: null },
        runtimeInfo
      )
    ).toMatchObject({
      id: "ping",
      ok: true,
      result: { pong: true },
    });
  });
});
