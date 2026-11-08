// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatPipelineSettingsClient } from "@/shared/runtime/chat-pipeline-settings";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendChatPipelineSettingsClient =
  createChatPipelineSettingsClient({
    call: (method, payload) =>
      backgroundJsRuntimeBridge.call(
        method,
        JSON.parse(JSON.stringify(payload)),
        120000
      ),
  });
