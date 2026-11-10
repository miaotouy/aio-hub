// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createQuickActionsClient } from "@/shared/runtime/quick-actions";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendQuickActionsClient = createQuickActionsClient({
  call: (method, payload) => backgroundJsRuntimeBridge.call(method, payload),
});
