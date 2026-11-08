// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createRecallWorkspaceClient } from "@/shared/runtime/recall-workspace";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendRecallWorkspaceClient = createRecallWorkspaceClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(
      method,
      JSON.parse(JSON.stringify(payload)),
      120000
    ),
});
