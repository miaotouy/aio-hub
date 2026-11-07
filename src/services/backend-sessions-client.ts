// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createSessionRepositoryClient } from "@/shared/runtime/sessions";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendSessionsClient = createSessionRepositoryClient({
  call: (method, payload) => backgroundJsRuntimeBridge.call(method, payload),
});
