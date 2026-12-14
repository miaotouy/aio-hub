import type { ProviderProfile } from "@aiohub/llm-core";
import type { LlmRequestOptions } from "../types";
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

/** Only a contiguous text suffix immediately after input can move to a native turn field. */
export function trailingTurnSystemCount(options: LlmRequestOptions): number {
  const messages = options.messages;
  if (options.vcpRequest || !messages) return 0;
  let start = messages.length;
  while (start > 0) {
    const { role, turnScopedSystem, content } = messages[start - 1];
    if (role !== "system" || !turnScopedSystem) break;
    const textOnly =
      typeof content === "string"
        ? !!content.trim()
        : content.every((part) => part.type === "text") &&
          content.some((part) => part.type === "text" && part.text.trim());
    if (!textOnly) return 0;
    start--;
  }
  const previous = messages[start - 1]?.role;
  return previous === "user" || previous === "tool"
    ? messages.length - start
    : 0;
}
