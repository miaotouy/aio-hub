import type { ChannelProfile } from "@aiohub/llm-core";
import type { LlmProfile } from "../../types/llm-profiles";

/** The route resolver needs model metadata, never credentials or request settings. */
export function createChannelRoutingSnapshot(
  profiles: readonly LlmProfile[]
): ChannelProfile[] {
  return profiles.map((profile) => ({
    id: profile.id,
    type: profile.type,
    channelType: profile.channelType,
    enabled: profile.enabled,
    customEndpoints: profile.customEndpoints,
    options: profile.options?.routingDefaults
      ? { routingDefaults: profile.options.routingDefaults }
      : undefined,
    virtualChannel: profile.virtualChannel,
    toolHandling: profile.toolHandling,
    models: profile.models.map((model) => ({
      id: model.id,
      routing: model.routing,
      capabilities: model.capabilities,
      virtualBindings: model.virtualBindings,
    })),
  }));
}
