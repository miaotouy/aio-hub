import { createHash } from "node:crypto";
import {
  ChannelConfigurationError,
  resolveChannelCandidates,
} from "@aiohub/llm-core";
import {
  BACKGROUND_RUNTIME_PROTOCOL_VERSION,
  type BackgroundJsRuntimeCandidateRequest,
  type BackgroundJsRuntimeRequest,
  type BackgroundJsRuntimeResponse,
} from "./protocol";

const operations = new Set([
  "chat",
  "embedding",
  "rerank",
  "transcription",
  "decision",
  "image",
  "audio",
  "video",
  "music",
]);

function candidateRequest(
  payload: unknown
): BackgroundJsRuntimeCandidateRequest {
  const value = payload as BackgroundJsRuntimeCandidateRequest | null;
  if (
    !value ||
    typeof value.profileId !== "string" ||
    !value.profileId ||
    typeof value.modelId !== "string" ||
    !value.modelId ||
    !operations.has(value.operation) ||
    !Array.isArray(value.profiles) ||
    (value.allowDisabledProfile !== undefined &&
      typeof value.allowDisabledProfile !== "boolean") ||
    (value.requiredCapabilities !== undefined &&
      (!Array.isArray(value.requiredCapabilities) ||
        value.requiredCapabilities.some(
          (capability) => typeof capability !== "string"
        ))) ||
    value.profiles.some(
      (profile) =>
        !profile ||
        typeof profile.id !== "string" ||
        typeof profile.type !== "string" ||
        typeof profile.enabled !== "boolean" ||
        !Array.isArray(profile.models) ||
        profile.models.some((model) => !model || typeof model.id !== "string")
    ) ||
    new Set(value.profiles.map((profile) => profile.id)).size !==
      value.profiles.length
  )
    throw new TypeError("渠道解析请求格式无效");
  return value;
}

export function dispatchBackgroundRuntimeRequest(
  request: BackgroundJsRuntimeRequest,
  runtimeInfo: object
): BackgroundJsRuntimeResponse {
  const reply = {
    protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
    id: request.id,
  };
  const failure = (
    code: string,
    message: string
  ): BackgroundJsRuntimeResponse => ({
    ...reply,
    ok: false,
    error: { code, message, retryable: false },
  });
  if (request.protocolVersion !== BACKGROUND_RUNTIME_PROTOCOL_VERSION)
    return failure(
      "PROTOCOL_VERSION_MISMATCH",
      "后台通信版本不匹配，请重启应用"
    );
  try {
    switch (request.method) {
      case "runtime.ping":
        return {
          ...reply,
          ok: true,
          result: { pong: true, respondedAt: new Date().toISOString() },
        };
      case "runtime.getInfo":
        return {
          ...reply,
          ok: true,
          result: {
            ...runtimeInfo,
            protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          },
        };
      case "channels.resolveCandidates": {
        const input = candidateRequest(request.payload);
        const profile = input.profiles.find(
          (profile) => profile.id === input.profileId
        );
        if (!profile)
          throw new ChannelConfigurationError("渠道绑定已失效，请重新选择渠道");
        const candidates = resolveChannelCandidates({ ...input, profile });
        return {
          ...reply,
          ok: true,
          result: {
            configurationRevision: createHash("sha256")
              .update(JSON.stringify(input.profiles))
              .digest("hex"),
            candidates: candidates.map(({ profile, model, adapterId }) => ({
              profileId: profile.id,
              modelId: model.id,
              adapterId,
            })),
          },
        };
      }
      default:
        return failure("METHOD_NOT_IMPLEMENTED", "后台方法未实现");
    }
  } catch (error) {
    if (error instanceof ChannelConfigurationError)
      return failure("CHANNEL_CONFIGURATION_INVALID", error.message);
    if (error instanceof TypeError)
      return failure("INVALID_REQUEST", "渠道解析请求格式无效");
    return failure("RUNTIME_CALL_FAILED", "后台请求执行失败，请重试");
  }
}
