// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ExternalAgentRpc } from "@/shared/runtime/external-agents";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";

export function callExternalAgent<M extends keyof ExternalAgentRpc>(
  method: M,
  params: ExternalAgentRpc[M]["params"]
) {
  return backgroundJsRuntimeBridge.call<ExternalAgentRpc[M]["result"]>(
    method,
    params
  );
}
