import type {
  ChannelCandidateResolution,
  ChannelProfile,
  LlmOperation,
} from "@aiohub/llm-core";

export const BACKGROUND_RUNTIME_PROTOCOL_VERSION = 2;

export type BackgroundJsRuntimeRequest = {
  protocolVersion: number;
  id: string;
  method: string;
  payload: unknown;
  timeoutMs?: number;
};

/** A logical binding against one credential-free routing snapshot. */
export type BackgroundJsRuntimeCandidateRequest = {
  profileId: string;
  modelId: string;
  operation: LlmOperation;
  profiles: ChannelProfile[];
  requiredCapabilities?: string[];
  allowDisabledProfile?: boolean;
};

export type BackgroundJsRuntimeCandidateResponse = ChannelCandidateResolution;

export type BackgroundConfigurationSaveRequest = {
  profiles: import("../types/llm-profiles").LlmProfile[];
  expectedRevision: string;
};
export type BackgroundConfigurationSnapshot =
  import("../llm-apis/configuration/profiles").LlmProfilesSnapshot;

export type BackgroundJsRuntimeError = {
  code: string;
  message: string;
  retryable: boolean;
};

export type BackgroundJsRuntimeResponse = {
  protocolVersion: number;
  id: string;
  ok: boolean;
  result?: unknown;
  error?: BackgroundJsRuntimeError;
};

export type BackgroundJsRuntimeStatus = {
  available: boolean;
  ready: boolean;
  generation: number;
  runtimeVersion?: string;
  lastHeartbeatAt?: number;
};

/** Unidirectional projection: key identifiers are hashed, selection stays in its RPC reply. */
export type BackgroundKeyStateEvent = {
  type: "key-state";
  snapshot: import("../llm-apis/configuration/keyProtocol").KeyStateSnapshot;
};

/** Bounded JSON transport, including full session trees and histories. */
export const BACKGROUND_RUNTIME_MAX_FRAME_BYTES = 128 * 1024 * 1024;

export type BackgroundUserProfilesChangedEvent = {
  type: "user-profiles-changed";
};

export type BackgroundWorldbooksChangedEvent = { type: "worldbooks-changed" };

export type BackgroundQuickActionsChangedEvent = {
  type: "quick-actions-changed";
};

export type BackgroundChatSettingsChangedEvent = {
  type: "chat-settings-changed";
};

export type BackgroundChatPipelineSettingsChangedEvent = {
  type: "chat-pipeline-settings-changed";
};

export type BackgroundSkillSettingsChangedEvent = {
  type: "skill-settings-changed";
};

export type BackgroundAssetEvent = {
  type: "asset-event";
  event: (typeof import("./assets/types").ASSET_EVENTS)[number];
  payload: unknown;
};

export type BackgroundRecallBackupProgressEvent = {
  type: "recall-backup-progress";
  payload: unknown;
};

/** No configuration or credential payload is broadcast. */
export type BackgroundVcpSettingsChangedEvent = {
  type: "vcp-settings-changed";
};

export type BackgroundVcpEmoticonsChangedEvent = {
  type: "vcp-emoticons-changed";
};
export type BackgroundVcpRuntimeChangedEvent = { type: "vcp-runtime-changed" };

export type BackgroundToolSettingsChangedEvent = {
  type: "tool-settings-changed";
};

export type BackgroundStartupChangedEvent = { type: "startup-changed" };

export type BackgroundPluginsChangedEvent = { type: "plugins-changed" };

export type BackgroundRecallWorkspaceChangedEvent = {
  type: "recall-workspace-changed";
};

export type BackgroundVisualPreviewChangedEvent = { type: "visual-preview-changed" };
export type BackgroundCanvasRuntimeChangedEvent = {
  type: "canvas-runtime-changed";
};

export type BackgroundCanvasFilesChangedEvent = {
  type: "canvas-files-changed";
};

/** Invalidation only; keys and complete configuration stay in direct settings replies. */
export type BackgroundDistillerySettingsChangedEvent = {
  type: "distillery-settings-changed";
};

export type BackgroundDistilleryRecipesChangedEvent = {
  type: "distillery-recipes-changed";
};

export type BackgroundDistilleryCookiesChangedEvent = {
  type: "distillery-cookies-changed";
};

export type BackgroundTranscriptionSettingsChangedEvent = {
  type: "transcription-settings-changed";
};

export type BackgroundAssetSettingsChangedEvent = {
  type: "asset-settings-changed";
};

export type BackgroundAgentsChangedEvent = { type: "agents-changed" };

export type BackgroundChatContextProgress = {
  type: "chat-context-progress";
  event: import("../shared/runtime/chat-context").ChatContextProgress;
};

export type BackgroundChatSearchEvent = {
  type: "chat-search-event";
  event: import("../shared/runtime/chat-search").ChatSearchEvent;
};

export type BackgroundSubAgentNavigationChangedEvent = {
  type: "sub-agent-navigation-changed";
};

export type BackgroundSessionImportsChangedEvent = {
  type: "session-imports-changed";
};
