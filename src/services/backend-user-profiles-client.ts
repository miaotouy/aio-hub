// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createUserProfileRepositoryClient } from "@/shared/runtime/user-profiles";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
export const backendUserProfilesClient = createUserProfileRepositoryClient({
  call: (method, payload) => backgroundJsRuntimeBridge.call(method, payload),
});
