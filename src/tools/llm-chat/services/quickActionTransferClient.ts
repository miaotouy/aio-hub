// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { executeBackendTask } from "@/services/backend-task-client";
import { QUICK_ACTION_TRANSFER_TOOL } from "@/shared/runtime/quick-action-transfers";
import type { ToolArguments } from "@/shared/runtime/tools";
export const executeQuickActionTransfer = <T>(
  method: "import" | "export",
  args: ToolArguments,
  onAccepted?: () => void
) =>
  executeBackendTask<T>(QUICK_ACTION_TRANSFER_TOOL, method, args, onAccepted);
