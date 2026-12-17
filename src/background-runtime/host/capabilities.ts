// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ModelServicePorts } from "../../llm-apis/execution/modelServices";
/** Host-selected network implementation. Channel RPCs cannot supply or replace it. */
export interface BackgroundModelHostCapabilities {
  createTransport: ModelServicePorts["createTransport"];
  diagnostics?: ModelServicePorts["diagnostics"];
  resolveProxy?(url: string): Promise<string>;
}
/** File and resource capabilities provided by the owning desktop host. */
export interface BackgroundContextHostCapabilities {
  runtimeRoot: string;
  appVersion?: string;
  appMode?: "development" | "release";
  browserCapture?: import("./browser").BrowserCapturePort;
  canvasTemplateRoot?: string;
  publishVisualPreviewChanged?(): void;
  agentPresetRoot?: string;
  pluginDevelopmentRoot?: string;
  recallBackup?: {
    port: import("./recall-backup").NativeRecallBackupPort;
    appVersion: string;
    emit(payload: unknown): void;
  };
  ownedAssets?: import("../assets/types").AssetStoragePorts;
  manageAssets?: import("./asset-management").AssetManagementPort;
  getBuiltinSkillRoot?(): Promise<string>;
  recallArchive?: import("./native-database-archive").NativeDatabaseArchivePort;
  knowledgeArchive?: import("./knowledge-archive").KnowledgeArchivePort;
  knowledge?: import("./context-knowledge").ContextKnowledgePort;
  listKnowledgeLibraries?(
    signal?: AbortSignal
  ): Promise<import("../../shared/knowledge/types").KnowledgeLibrary[]>;
  recall?: import("./context-recall").ContextRecallPort;
  importGeneratedAsset?(
    request: import("./generated-assets").GeneratedAssetRequest
  ): Promise<import("../../types/asset-management").Asset>;
  publishTranscriptionResult?(
    reference: import("./transcription-result").TranscriptionPublication
  ): Promise<import("../../types/asset-management").Asset>;
  getAssetRoot(signal?: AbortSignal): Promise<string>;
  getAssetById?(
    id: string,
    signal?: AbortSignal
  ): Promise<import("../../types/asset-management").Asset | null>;
  recycleFile?(
    request: import("./file-recycle").FileRecycleRequest,
    signal?: AbortSignal
  ): Promise<unknown>;
  getDefaultFileDirectories?(signal?: AbortSignal): Promise<string[]>;
  getLocalSecurity(
    signal?: AbortSignal
  ): Promise<import("./context-file-policy").ContextFilePolicy>;
}
