// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type {
  BackgroundRecallBackupProgressEvent,
  BackgroundAssetEvent,
  BackgroundSkillSettingsChangedEvent,
  BackgroundVcpSettingsChangedEvent,
  BackgroundVcpRuntimeChangedEvent,
  BackgroundVcpEmoticonsChangedEvent,
  BackgroundToolSettingsChangedEvent,
  BackgroundStartupChangedEvent,
  BackgroundPluginsChangedEvent,
  BackgroundKeyStateEvent,
  BackgroundChatPipelineSettingsChangedEvent,
  BackgroundChatSettingsChangedEvent,
  BackgroundQuickActionsChangedEvent,
  BackgroundWorldbooksChangedEvent,
  BackgroundRecallWorkspaceChangedEvent,
  BackgroundCanvasFilesChangedEvent,
  BackgroundVisualPreviewChangedEvent,
  BackgroundCanvasRuntimeChangedEvent,
  BackgroundDistillerySettingsChangedEvent,
  BackgroundTranscriptionSettingsChangedEvent,
  BackgroundAssetSettingsChangedEvent,
  BackgroundDistilleryRecipesChangedEvent,
  BackgroundDistilleryCookiesChangedEvent,
  BackgroundUserProfilesChangedEvent,
  BackgroundAgentsChangedEvent,
  BackgroundChatContextProgress,
  BackgroundChatSearchEvent,
  BackgroundSessionImportsChangedEvent,
  BackgroundSubAgentNavigationChangedEvent,
  BackgroundJsRuntimeRequest,
  BackgroundJsRuntimeResponse,
} from "../src/background-runtime/protocol";

import type {
  HostServiceRequest,
  HostServiceResponse,
} from "./background-host-protocol";

export {
  BACKGROUND_RUNTIME_VERSION,
  BACKGROUND_HEARTBEAT_INTERVAL_MS,
} from "../src/background-runtime/runtime-version";
export type BackgroundWorkerMessage =
  | { type: "ready"; runtimeVersion: string }
  | { type: "heartbeat" }
  | { type: "response"; response: BackgroundJsRuntimeResponse }
  | BackgroundUserProfilesChangedEvent
  | BackgroundAgentsChangedEvent
  | { type: "chat-generations-changed"; ids: string[] }
  | BackgroundChatContextProgress
  | BackgroundChatSearchEvent
  | BackgroundSessionImportsChangedEvent
  | BackgroundSubAgentNavigationChangedEvent
  | BackgroundChatPipelineSettingsChangedEvent
  | BackgroundQuickActionsChangedEvent
  | BackgroundChatSettingsChangedEvent
  | BackgroundWorldbooksChangedEvent
  | BackgroundRecallWorkspaceChangedEvent
  | BackgroundCanvasFilesChangedEvent
  | BackgroundVisualPreviewChangedEvent
  | BackgroundCanvasRuntimeChangedEvent
  | BackgroundTranscriptionSettingsChangedEvent
  | BackgroundAssetSettingsChangedEvent
  | BackgroundDistillerySettingsChangedEvent
  | BackgroundDistilleryRecipesChangedEvent
  | BackgroundDistilleryCookiesChangedEvent
  | BackgroundRecallBackupProgressEvent
  | BackgroundAssetEvent
  | BackgroundSkillSettingsChangedEvent
  | BackgroundVcpSettingsChangedEvent
  | BackgroundVcpRuntimeChangedEvent
  | BackgroundVcpEmoticonsChangedEvent
  | BackgroundToolSettingsChangedEvent
  | BackgroundStartupChangedEvent
  | BackgroundPluginsChangedEvent
  | BackgroundKeyStateEvent
  | HostServiceRequest;
export type BackgroundHostMessage =
  | HostServiceResponse
  | { type: "shutdown"; reason?: "restart" }
  | {
      type: "request";
      request: BackgroundJsRuntimeRequest;
    };
