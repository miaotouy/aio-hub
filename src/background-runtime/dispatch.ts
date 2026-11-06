import {
  resolveChannelCandidates,
  type ChannelProfile,
  type LlmOperation,
} from "@aiohub/llm-core";
import type {
  BackgroundJsRuntimeCandidateRequest,
  BackgroundJsRuntimeRequest,
  BackgroundJsRuntimeResponse,
} from "./protocol";

export function dispatchBackgroundRuntimeRequest(
  request: BackgroundJsRuntimeRequest,
  runtimeInfo: object
): BackgroundJsRuntimeResponse {
  try {
    switch (request.method) {
      case "runtime.ping":
        return {
          id: request.id,
          ok: true,
          result: { pong: true, respondedAt: new Date().toISOString() },
        };
      case "runtime.getInfo":
        return {
          id: request.id,
          ok: true,
          result: runtimeInfo,
        };
      case "channels.resolveCandidates": {
        const input = request.payload as BackgroundJsRuntimeCandidateRequest;
        const profile = input.profile as ChannelProfile;
        const profiles = input.profiles as ChannelProfile[];
        const candidates = resolveChannelCandidates({
          profile,
          modelId: input.modelId,
          operation: input.operation as LlmOperation,
          profiles,
          requiredCapabilities: input.requiredCapabilities,
          allowDisabledProfile: input.allowDisabledProfile,
        });
        return {
          id: request.id,
          ok: true,
          result: candidates.map(
            ({ profile: candidateProfile, model, adapterId }) => ({
              profileId: candidateProfile.id,
              modelId: model.id,
              adapterId,
            })
          ),
        };
      }
      default:
        return {
          id: request.id,
          ok: false,
          error: {
            code: "METHOD_NOT_IMPLEMENTED",
            message: `Background JS Runtime method is not implemented: ${request.method}`,
          },
        };
    }
  } catch (error) {
    return {
      id: request.id,
      ok: false,
      error: {
        code:
          error && typeof error === "object" && "name" in error
            ? String(error.name)
            : "RUNTIME_CALL_FAILED",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
