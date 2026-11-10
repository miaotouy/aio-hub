// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { useQuickActionStore } from "../stores/quickActionStore";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  QUICK_ACTION_IMPORT_MAX_BYTES,
  type QuickActionImportResult,
} from "@/shared/runtime/quick-action-transfers";
import { executeQuickActionTransfer } from "./quickActionTransferClient";
import type { ToolArguments } from "@/shared/runtime/tools";
const errorHandler = createModuleErrorHandler(
  "llm-chat/quickActionImportService"
);
async function importInput(args: ToolArguments): Promise<string> {
  const saved = await executeQuickActionTransfer<QuickActionImportResult>(
    "import",
    args
  );
  try {
    await useQuickActionStore().loadQuickActions();
  } catch {
    throw Error("快捷操作组已保存，请重新加载列表；导入结果可在工具任务查看");
  }
  return saved.id;
}
/** Browser-selected files remain input bytes; parsing and saving belong to the backend. */
export async function importQuickActionSet(file: File): Promise<string | null> {
  try {
    if (file.size > QUICK_ACTION_IMPORT_MAX_BYTES)
      throw Error("快捷操作导入文件需在 8 MiB 以内，请整理后重试");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer()
    );
    return await importInput({ text, filename: file.name });
  } catch (error) {
    errorHandler.handle(error as Error, {
      userMessage: "导入快捷操作文件失败",
    });
    return null;
  }
}
export async function importQuickActionFromPath(
  path: string
): Promise<string | null> {
  try {
    return await importInput({ path });
  } catch (error) {
    errorHandler.handle(error as Error, {
      userMessage: "导入快捷操作文件失败",
    });
    return null;
  }
}
