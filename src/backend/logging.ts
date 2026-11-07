// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ToolLogger } from "./tools/types";
/** stdout belongs to the worker protocol. Backend diagnostics always use stderr. */
export function createModuleLogger(module: string): ToolLogger {
  const write = (level: string, message: string, details?: unknown) => {
    console.warn("[" + module + "] [" + level + "] " + message, details ?? "");
  };
  return {
    debug: (message, details) => write("debug", message, details),
    info: (message, details) => write("info", message, details),
    warn: (message, details) => write("warn", message, details),
    error: (message, details) => write("error", message, details),
  };
}
