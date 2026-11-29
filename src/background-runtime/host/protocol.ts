// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ContextFilePolicy } from "./context-file-policy";
import type { LlmProfilesSnapshot } from "../../llm-apis/configuration/profiles";
import type {
  ExecutionKeyCommand,
  KeyCommandReply,
} from "../../llm-apis/configuration/keyProtocol";

/** Private worker-to-host capabilities, separate from page RPC. */
export type { ExecutionKeyCommand } from "../../llm-apis/configuration/keyProtocol";
export interface BackgroundHostServices {
  "host.initialize": {
    params: undefined;
    result: {
      root: string;
      runtimeRoot: string;
      canvasTemplateRoot?: string;
      agentPresetRoot?: string;
      pluginDevelopmentRoot?: string;
      assetStorageEnabled?: true;
      browserCaptureEnabled?: true;
      knowledgeArchiveEnabled?: true;
      recallArchiveEnabled?: true;
      appVersion?: string;
      appMode?: "development" | "release";
    };
  };
  "context.knowledge.archive": {
    params: import("../../shared/runtime/knowledge-archive").KnowledgeArchiveRequest;
    result: import("../../shared/runtime/knowledge-archive").KnowledgeArchiveStatus;
  };
  "context.knowledge.run": {
    params: import("./context-knowledge").ContextKnowledgeRequest;
    result: unknown;
  };
  "context.knowledge.listLibraries": {
    params: undefined;
    result: import("../../shared/knowledge/types").KnowledgeLibrary[];
  };
  "context.recall.archive": {
    params: import("../../shared/runtime/native-database-archive").NativeDatabaseArchiveRequest;
    result: import("../../shared/runtime/native-database-archive").NativeDatabaseArchiveStatus;
  };
  "context.recall.backup": {
    params: import("./recall-backup").NativeRecallBackupRequest;
    result: unknown;
  };
  "context.recall.run": {
    params: import("./context-recall").ContextRecallRequest;
    result: unknown;
  };
  "context.skills.builtinRoot": { params: undefined; result: string };
  "context.files.policy": { params: undefined; result: ContextFilePolicy };
  "context.files.recycle": {
    params: import("./file-recycle").FileRecycleRequest;
    result: unknown;
  };
  "context.assets.importGenerated": {
    params: import("./generated-assets").GeneratedAssetRequest;
    result: import("../../types/asset-management").Asset;
  };
  "context.assets.publishTranscription": {
    params: import("./transcription-result").TranscriptionPublication;
    result: import("../../types/asset-management").Asset;
  };
  "context.assets.inspect": {
    params: {
      path: string;
      assetType: import("../../types/asset-management").AssetType;
      generateThumbnail: boolean;
    };
    result: {
      metadata: import("../../types/asset-management").AssetMetadata;
      thumbnailBase64?: string;
    };
  };
  "context.assets.trash": { params: { path: string }; result: null };
  "context.assets.manage": {
    params: import("../../shared/runtime/assets").AssetManagementRequest;
    result: unknown;
  };
  "context.assets.root": { params: undefined; result: string };
  "context.assets.get": {
    params: { id: string };
    result: import("../../types/asset-management").Asset | null;
  };
  "context.browser.capture": {
    params: import("./browser").BrowserCaptureRequest;
    result: import("./browser").BrowserCaptureResult;
  };
  "context.browser.cancel": { params: { id: string }; result: null };
  "context.files.directories": { params: undefined; result: string[] };
  "llm.proxy.resolve": { params: { url: string }; result: string };
  "llm.configuration.load": { params: undefined; result: LlmProfilesSnapshot };
  "llm.keys.execute": {
    params: ExecutionKeyCommand;
    result: Pick<KeyCommandReply, "key" | "unavailable">;
  };
}
export type HostServiceMethod = keyof BackgroundHostServices;
export type HostServiceRequest = {
  [M in HostServiceMethod]: {
    type: "host-request";
    id: number;
    method: M;
    params: BackgroundHostServices[M]["params"];
  };
}[HostServiceMethod];
export type HostServiceResponse = {
  type: "host-response";
  id: number;
} & (
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } }
);
export type HostServiceHandler = (
  request: HostServiceRequest
) => Promise<unknown>;
