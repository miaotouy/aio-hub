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
import { customMessage } from "@/utils/customMessage";
import { save } from "@/platform/native/dialog";
import {
  quickActionExportName,
  type QuickActionExportResult,
} from "@/shared/runtime/quick-action-transfers";
import { executeQuickActionTransfer } from "./quickActionTransferClient";
const errorHandler = createModuleErrorHandler(
  "llm-chat/quickActionExportService"
);
async function exportSets(
  ids: string[],
  format: "json" | "zip"
): Promise<void> {
  try {
    if (!ids.length) {
      customMessage.warning("没有可导出的内容");
      return;
    }
    const store = useQuickActionStore(),
      selected = await Promise.all(
        ids.map((id) => store.getQuickActionSet(id))
      );
    if (selected.some((set) => !set?.repositoryRevision))
      throw Error("部分快捷操作组已变化，请重新加载后导出");
    const sets = selected.map((set) => ({
      id: set!.id,
      expectedRevision: set!.repositoryRevision!,
    }));
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const destination = await save({
      defaultPath:
        format === "json"
          ? quickActionExportName(selected[0]!.name) + ".json"
          : "quick_actions_export_" + date + ".zip",
      filters: [
        {
          name: format === "json" ? "AIO Quick Action Set" : "Zip Archive",
          extensions: [format],
        },
      ],
    });
    if (!destination) return;
    const result = await executeQuickActionTransfer<QuickActionExportResult>(
      "export",
      { sets, destination, format },
      () => {
        customMessage.info("已开始导出，可在工具任务查看进度与结果");
      }
    );
    customMessage.success("成功导出 " + result.count + " 个快捷操作组");
  } catch (error) {
    errorHandler.error(error as Error, "导出快捷操作组失败");
  }
}
export const exportQuickActionSet = (id: string) => exportSets([id], "json");
export const exportQuickActionSetsBatch = (ids: string[]) =>
  exportSets(ids, "zip");
