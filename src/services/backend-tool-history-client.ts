// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import {
  TOOL_HISTORY_METHOD,
  type HistoryCommand,
} from "../shared/runtime/tool-history";
export function callToolHistory<T>(command: HistoryCommand): Promise<T> {
  return backgroundJsRuntimeBridge.call<T>(
    TOOL_HISTORY_METHOD,
    command,
    120000
  );
}
