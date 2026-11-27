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

import { browserModelClients } from "../services/browser-model-clients";
import { getHostCapability } from "../platform/core/capabilities";
import { createDesktopChannelClient } from "../services/desktop-channel-client";
import type {
  LlmRequestOptions,
  MediaGenerationOptions,
} from "../llm-apis/types";
import { useLlmProfiles } from "./useLlmProfiles";
import type { CallTaskContext } from "../shared/runtime/call-logs";
import type { MediaAssetOutput } from "../shared/runtime/media-generation";

/** Desktop requests belong to the application Worker. Browser execution loads on demand. */
export function useLlmRequest() {
  const { profiles } = useLlmProfiles();
  const background = createDesktopChannelClient();
  let browser:
    | Promise<
        ReturnType<
          typeof import("../services/browser-channel-client").createBrowserChannelClient
        >
      >
    | undefined;
  const getBrowser = () =>
    (browser ??= browserModelClients
      .channel()
      .then((module) => module.createBrowserChannelClient())
      .catch((error) => {
        browser = undefined;
        throw error;
      }));
  return {
    async sendRequest(
      options: LlmRequestOptions | MediaGenerationOptions,
      mediaOutput?: MediaAssetOutput,
      callContext?: CallTaskContext
    ) {
      options.signal?.throwIfAborted();
      if (
        !browserModelClients ||
        getHostCapability("backgroundJsRuntime").available
      )
        return callContext
          ? background.sendRequest(options, mediaOutput, callContext)
          : mediaOutput
            ? background.sendRequest(options, mediaOutput)
            : background.sendRequest(options);
      return (await getBrowser()).sendRequest(options);
    },
    getNetworkStrategy: (profileId: string) =>
      profiles.value.find((item) => item.id === profileId)?.networkStrategy ??
      "auto",
  };
}
