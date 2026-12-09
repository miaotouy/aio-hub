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

/** 历史索引与详情由共享后台串行维护，沿用原有文件路径。 */
import { callToolHistory } from "@/services/backend-tool-history-client";
import type { HistoryIndex } from "@/shared/runtime/tool-history";
import type {
  OcrHistoryIndexItem,
  OcrHistoryRecord,
  OcrEngineConfig,
} from "../../../shared/ocr/types";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { nanoid } from "nanoid";

const errorHandler = createModuleErrorHandler("smart-ocr/history");
const module = "smart-ocr" as const;

function getEngineDetail(config: OcrEngineConfig): string {
  switch (config.type) {
    case "tesseract":
      return config.language;
    case "vlm":
      return config.modelId;
    case "cloud":
      return config.name;
    case "plugin":
      return `${config.pluginId}/${
        config.contributionId ||
        ((config as OcrEngineConfig & { method?: string }).method ?? "")
      }`;
    default:
      return "";
  }
}

export function useOcrHistory() {
  const loadHistoryIndex = () =>
    callToolHistory<HistoryIndex<OcrHistoryIndexItem>>({
      module,
      action: "list",
    });
  async function loadFullRecord(id: string): Promise<OcrHistoryRecord | null> {
    try {
      return await callToolHistory({ module, action: "read", id });
    } catch (error) {
      errorHandler.handle(error as Error, {
        userMessage: "加载历史记录失败",
        context: { recordId: id },
        showToUser: false,
      });
      return null;
    }
  }
  async function addRecord(
    recordData: Omit<OcrHistoryRecord, "id">,
    asset: import("@/types/asset-management").Asset
  ): Promise<OcrHistoryRecord> {
    const record: OcrHistoryRecord = { ...recordData, id: nanoid() };
    const item: OcrHistoryIndexItem = {
      id: record.id,
      assetId: record.assetId,
      assetPath: asset.path,
      assetMimeType: asset.mimeType,
      engine: record.engine,
      createdAt: record.createdAt,
      textPreview: record.results
        .map((r) => r.text)
        .join("\n")
        .substring(0, 100),
      engineDetail: getEngineDetail(record.engineConfig),
    };
    await callToolHistory({ module, action: "add", record, item });
    return record;
  }
  const deleteRecord = (id: string) =>
    callToolHistory<void>({ module, action: "delete", id });
  return { loadHistoryIndex, loadFullRecord, addRecord, deleteRecord };
}
