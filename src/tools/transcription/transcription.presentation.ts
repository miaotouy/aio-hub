// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { invokeAsset } from "@/services/backend-assets-client";
import { markRaw } from "vue";
import { TranscriptionIcon } from "@aiohub/tool-icons";
import type { ToolConfig } from "@/presentation/tools";
import type { ToolPresentation } from "@/presentation/tools";
import { FileText } from "lucide-vue-next";
import { join } from "@/platform/native/path";
import { writeTextFile } from "@/platform/native/fs";
import { useTranscriptionStore } from "./stores/transcriptionStore";
import { useTranscriptionViewer } from "@/composables/useTranscriptionViewer";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { smartDecode } from "@/utils/encoding";
import { customMessage } from "@/utils/customMessage";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { Asset, AssetSidecarAction } from "@/types/asset-management";

const errorHandler = createModuleErrorHandler("transcription/registry");

const logger = createModuleLogger("transcription/registry");

export async function openTranscriptionViewer(asset: Asset): Promise<void> {
  const derived = asset.metadata?.derived?.transcription;
  if (!derived || !derived.path) {
    customMessage.warning("该资产没有转写内容");
    return;
  }

  try {
    logger.debug("正在读取转写内容", {
      assetId: asset.id,
      path: derived.path,
    });
    const buffer = await assetManagerEngine.getAssetBinary(derived.path);
    const text = smartDecode(buffer);

    const transcriptionViewer = useTranscriptionViewer();
    transcriptionViewer.show({
      asset,
      initialContent: text,
      showRegenerate: false,
      onSave: async (content) => {
        const d = asset.metadata?.derived?.transcription;
        if (!d || !d.path) return;

        const basePath = await assetManagerEngine.getAssetBasePath();
        const fullPath = await join(basePath, d.path);

        await writeTextFile(fullPath, content);

        // 更新元数据中的更新时间
        await invokeAsset("update_asset_derived_data", {
          assetId: asset.id,
          key: "transcription",
          data: {
            ...d,
            updatedAt: new Date().toISOString(),
          },
        });

        customMessage.success("转写内容已保存");
        transcriptionViewer.close();
      },
      onDelete: async () => {
        await invokeAsset("remove_asset_derived_data", {
          assetId: asset.id,
          key: "transcription",
        });
        // 从本地 store 移除任务，防止 completed 状态的任务残留导致 UI 误判
        const store = useTranscriptionStore();
        const task = store.tasks.find((t) => t.assetId === asset.id);
        if (task) {
          store.removeTask(task.id);
        }
        // 同步更新本地 asset 元数据，使右键菜单的 isVisible 条件重新计算
        if (asset.metadata?.derived) {
          delete asset.metadata.derived.transcription;
        }
        customMessage.success("转写内容已删除");
        transcriptionViewer.close();
      },
    });
  } catch (error) {
    errorHandler.error(error, "读取转写内容失败");
  }
}

export function getAssetSidecarActions(): AssetSidecarAction[] {
  return [
    {
      id: "view-transcription",
      label: "查看转写",
      icon: markRaw(FileText),
      isVisible: (asset) => !!asset.metadata?.derived?.transcription?.path,
      handler: (asset) => openTranscriptionViewer(asset),
      divided: true,
      order: 100,
    },
  ];
}

export const toolConfig: ToolConfig = {
  name: "多模态转写",
  path: "/transcription",
  runMode: "main-only",
  icon: markRaw(TranscriptionIcon),
  component: () => import("./TranscriptionTool.vue"),
  description: "从图片、音频、视频和 PDF 中提取文本内容",
  category: ["AI 工具", "媒体工具"],
  version: "2.8.1",
};

export default {
  id: "transcription",
  toolConfig,
  getAssetSidecarActions,
} satisfies ToolPresentation;
