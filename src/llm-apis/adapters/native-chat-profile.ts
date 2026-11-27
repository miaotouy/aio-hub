import type { ProviderProfile } from "@aiohub/llm-core";
import type { LlmProfile } from "../../types/llm-profiles";
import type { ChatAdapterPorts } from "../execution/chatAdapterPorts";

/** Build the wire profile after routing has selected the chat protocol. */
export function nativeChatProfile(
  profile: LlmProfile,
  endpoint: "responses" | "anthropicMessages" | "geminiGenerateContent",
  resolveCustomHeaders: ChatAdapterPorts["resolveCustomHeaders"]
): ProviderProfile {
  const vcp = (profile.channelType ?? profile.type) === "vcp";
  const headers = resolveCustomHeaders(profile.customHeaders);
  const key = profile.apiKeys?.[0];
  const path =
    profile.customEndpoints?.[endpoint] ||
    (!vcp ? profile.customEndpoints?.chatCompletions : undefined);
  // VCP authenticates the gateway, including on Messages and GenerateContent.
  // Keeping apiKey unset also keeps the Gemini serializer from adding ?key=.
  const bearer =
    vcp &&
    key &&
    !Object.keys(headers).some((k) => k.toLowerCase() === "authorization");
  return {
    provider: profile.type,
    baseUrl:
      vcp && endpoint === "geminiGenerateContent" && !path
        ? profile.baseUrl.replace(/\/v1\/?$/, "")
        : profile.baseUrl,
    apiKey: vcp ? undefined : key,
    headers: bearer ? { ...headers, Authorization: `Bearer ${key}` } : headers,
    endpoints: path
      ? { [endpoint === "anthropicMessages" ? "messages" : endpoint]: path }
      : undefined,
  };
}
