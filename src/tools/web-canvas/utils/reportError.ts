// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
const errors = createModuleErrorHandler("Canvas/Projects");
/** Keep diagnostic context in the error queue; project feedback shows only the action and recovery step. */
export function reportCanvasError(error: unknown, action: string) {
  errors.handle(error, { showToUser: false });
  const value = error as { code?: unknown; message?: unknown };
  const detail =
    typeof value?.code === "string" &&
    value.code.startsWith("CANVAS_") &&
    typeof value.message === "string"
      ? value.message
      : "操作结果待确认，请重试或扫描项目状态";
  customMessage.error({ message: action + "：" + detail, grouping: true });
}
