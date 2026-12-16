// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  ASSET_MANAGEMENT_TOOL_ID,
  ASSET_QUERY_COMMANDS,
  ASSET_TASK_COMMANDS,
  type AssetCommand,
} from "../../shared/runtime/assets";
import type { AssetManagementPort } from "../../background-runtime/host/asset-management";
import type { JsonValue } from "../../shared/runtime/tools";
import { ToolRuntimeError, type ToolService } from "../tools/types";
import { createModuleLogger } from "../logging";
import { writeAssetImportDiagnostic } from "../../background-runtime/assets/import-diagnostics";
import type { Asset, AssetImportResult } from "../../types/asset-management";
const logger = createModuleLogger("backend/assets");
const labels: Record<AssetCommand, string> = {
  get_asset_base_path: "读取资产目录",
  list_all_assets: "读取资产列表",
  get_asset_by_id: "读取资产信息",
  list_assets_paginated: "查询资产",
  list_gallery_assets: "查询画廊",
  preview_gallery_cleanup: "预览弃用清理",
  remove_gallery_source: "移除生成来源",
  set_asset_favorite: "更新资产收藏",
  set_gallery_discarded: "更新弃用状态",
  save_asset_generation: "保存生成参数",
  commit_gallery_cleanup: "清理弃用来源",
  get_asset_stats: "读取资产统计",
  find_duplicate_files: "扫描重复文件",
  import_asset_from_path: "导入文件",
  import_asset_from_bytes: "导入资产",
  add_asset_source: "关联资产来源",
  remove_asset_source: "移除资产来源",
  remove_asset_completely: "删除资产",
  remove_assets_completely: "批量删除资产",
  rebuild_hash_index: "重建查重索引",
  rebuild_catalog_index: "重建资产目录",
  save_asset_thumbnail: "保存缩略图",
  update_audio_waveform: "保存音频波形",
  update_asset_derived_data: "保存附属数据",
  remove_asset_derived_data: "删除附属数据",
  find_asset_by_hash: "查重并关联来源",
};
/** Durable orchestration. The private host port retains the existing single catalog and backup lock. */
export function createAssetManagementTool(
  run: AssetManagementPort,
  root: string
): ToolService {
  let writes = Promise.resolve<unknown>(undefined);
  return {
    id: ASSET_MANAGEMENT_TOOL_ID,
    name: "资产管理",
    description: "导入、查询和管理资产文件及索引",
    methods: [...ASSET_QUERY_COMMANDS, ...ASSET_TASK_COMMANDS].map(
      (command) => {
        const query = (ASSET_QUERY_COMMANDS as readonly string[]).includes(
          command
        );
        return {
          ...(query ? { kind: "query" as const } : {}),
          ...(query
            ? { defaultTimeoutMs: 120000 }
            : { timeoutPolicy: "domain" as const }),
          metadata: {
            name: command,
            displayName: labels[command],
            parameters: [],
            returnType: "object",
            agentCallable: false,
          },
          // Source bytes, thumbnails and derived text stay out of task audit storage.
          summarizeRequest: () => null,
          async invoke(args, context) {
            const isImport =
              command === "import_asset_from_path" ||
              command === "import_asset_from_bytes";
            const started = performance.now();
            let admitted = started;
            let completed = false;
            let asset: Asset | undefined;
            const operation = async () => {
              admitted = performance.now();
              context.signal.throwIfAborted();
              // Once admitted, retain the lease until the native catalog operation actually settles.
              try {
                const result = (await run({ command, args })) ?? null;
                if (isImport)
                  asset =
                    command === "import_asset_from_path"
                      ? (result as AssetImportResult).asset
                      : (result as Asset);
                completed = true;
                return result as JsonValue;
              } catch (error) {
                context.signal.throwIfAborted();
                if (error instanceof ToolRuntimeError) throw error;
                logger.error("资产操作失败", { command, error });
                throw new ToolRuntimeError(
                  "ASSET_OPERATION_FAILED",
                  "资产操作失败，请检查文件和资产目录是否可访问后重试"
                );
              }
            };
            if (query) return operation();
            const pending = writes.catch(() => {}).then(operation);
            writes = pending;
            try {
              return await pending;
            } finally {
              if (isImport)
                writeAssetImportDiagnostic(root, {
                  event: "task",
                  taskId: context.taskId,
                  command,
                  assetId: asset?.id,
                  firstImportId: asset?.metadata?.importTiming?.importId,
                  outcome: context.signal.aborted
                    ? "cancelled"
                    : completed
                      ? "completed"
                      : "failed",
                  queueMs: Math.round((admitted - started) * 100) / 100,
                  executeMs:
                    Math.round((performance.now() - admitted) * 100) / 100,
                  totalMs:
                    Math.round((performance.now() - started) * 100) / 100,
                });
            }
          },
        };
      }
    ),
    async dispose() {
      await writes.catch(() => {});
    },
  };
}
