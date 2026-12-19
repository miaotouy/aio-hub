/** Backend capture tokens are opaque; the browser-only memory adapter uses local counters. */
export type SnapshotEpoch = string | number;
import type { ReasoningRemovals, TokenUsage } from "@aiohub/llm-core";

export interface ExecutedMacroSummary {
  name: string;
  occurrence: number;
  argsHash?: string;
  outputLength: number;
  outputHash: string;
  preview?: string;
}
export interface SnapshotSource {
  vcpExpanded?: boolean;
  /** Digest of the two text spans around a uniquely located local clock output. */
  withoutClockHash?: string;
  originalRole?: string;
  sourceKey: string;
  occurrence: number;
  sourceType?: string;
  sourceId?: string | number;
  sourceName?: string;
  presetContributions?: Array<{ partId: string; optionId?: string }>;
  parentSourceKeys?: string[];
  contentHash: string;
  charLength: number;
  executedMacros?: ExecutedMacroSummary[];
}
export interface SnapshotContentPart {
  vcpPlaceholders?: string[];
  kind: string;
  contentHash: string;
  charLength?: number;
  textPreview?: string;
  textState?: "omitted" | "full" | "truncated" | "redacted";
  sourceKeys: string[];
}
export interface SnapshotMessageItem {
  reasoningIdHash?: string;
  role: string;
  wireHash: string;
  parts: SnapshotContentPart[];
  sourceKeys: string[];
}
export interface SnapshotRoute {
  logicalProfileId: string;
  logicalModelId: string;
  actualProfileId: string;
  actualModelId: string;
  providerType: string;
  adapterId?: string;
  cacheScopeFingerprint?: string;
}
export interface SnapshotTransformation {
  name: string;
  beforeHash: string;
  afterHash: string;
  removedSourceIds: string[];
}
export interface ChatRequestAttemptSnapshot {
  attemptId: string;
  requestId: string;
  attemptIndex: number;
  sessionId: string;
  assistantNodeIds: string[];
  triggerNodeId?: string;
  startedAt: number;
  endedAt?: number;
  status: "completed" | "error" | "aborted";
  route: SnapshotRoute;
  captureQuality: "complete" | "partial" | "summaryOnly";
  inputHash: string;
  promptOptionsHash?: string;
  topLevelSystem?: Omit<SnapshotMessageItem, "role"> & { afterInput?: boolean };
  reasoningRemovals?: ReasoningRemovals;
  reasoningRemovalItems?: Array<{
    idHash: string;
    reason: keyof ReasoningRemovals;
  }>;
  messages: SnapshotMessageItem[];
  toolDelivery?: import("../tool-delivery").ChatToolDelivery;
  presetConditionSkips?: import("../tool-delivery").PresetConditionSkip[];
  presetToolWarnings?: import("../tool-delivery").PresetToolWarning[];
  nativeToolsDigest?: { count: number; schemaHash: string };
  sources: SnapshotSource[];
  transformations?: SnapshotTransformation[];
  providerUsageStatus: "missing" | "partial" | "reported";
  reportedUsageFields?: Record<string, number>;
  providerUsage?: TokenUsage;
  estimatedUsage?: TokenUsage;
  processingScope?: "server";
}
export interface ContextTrajectoryEntry {
  attemptId: string;
  requestId: string;
  triggerNodeId?: string;
  assistantNodeIds: string[];
  attemptIndex: number;
  startedAt: number;
  model: string;
  status: ChatRequestAttemptSnapshot["status"];
  baselineId?: string;
  summary: string;
}
export interface SessionRequestSnapshotFile {
  schemaVersion: 1;
  sessionId: string;
  updatedAt: number;
  attempts: ChatRequestAttemptSnapshot[];
  _persistence?: { revision: number };
}
