// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { executeBackendTask } from "@/services/backend-task-client";
import { SESSION_TRANSFER_TOOL } from "@/shared/runtime/session-transfers";
import type { ToolArguments } from "@/shared/runtime/tools";
export const executeSessionTransfer = <T>(
  method: "import" | "export",
  args: ToolArguments,
  onAccepted?: () => void
) => executeBackendTask<T>(SESSION_TRANSFER_TOOL, method, args, onAccepted);
