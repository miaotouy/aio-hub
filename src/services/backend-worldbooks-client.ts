// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createWorldbooksClient } from "@/shared/runtime/worldbooks";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendWorldbooksClient = createWorldbooksClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(
      method,
      JSON.parse(JSON.stringify(payload)),
      120000
    ),
});
