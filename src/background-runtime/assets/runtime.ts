// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { assetId, text, galleryModule, record } from "./asset-store";
import type {
  AssetRelease,
  AssetRemovalScope,
  AssetRemovalPreparation,
  AssetRemovalResult,
  AssetRemovalWork,
} from "./removal";
import { AssetManager } from "./asset-manager";
import type { TranscriptionResultsPort } from "../../shared/transcription/results";
import type { AssetStoragePorts } from "./types";
import {
  ASSET_QUERY_COMMANDS,
  ASSET_TASK_COMMANDS,
} from "../../shared/runtime/assets";
import type { Asset, GalleryCleanupTarget } from "../../types/asset-management";
import type { BackgroundContextHostCapabilities } from "../host/capabilities";
import {
  generatedAssetRequest,
  generatedAssetOptions,
} from "../host/generated-assets";
import { assertArguments } from "../../backend/tools/types";
import type { AssetHostMethod } from "./private-protocol";
import { assetPath } from "../host/asset-path";
const commands: ReadonlySet<string> = new Set([
  ...ASSET_QUERY_COMMANDS,
  ...ASSET_TASK_COMMANDS,
  "get_asset_binary",
  "get_asset_base64",
  "read_text_file",
  "delete_asset",
  "convert_legacy_document",
  "detect_libreoffice_path",
  "detect_asset_manager_document_converters",
  "check_asset_manager_document_converter",
]);
/** One file/catalog owner shared by management, generation and in-process backup orchestration. */
export class AssetRuntime {
  readonly manager: AssetManager;
  private closing = false;
  private stopping?: Promise<void>;
  private removalScope?: AssetRemovalScope;
  constructor(root: string, ports: AssetStoragePorts) {
    this.manager = new AssetManager({ root, ...ports });
  }
  connectRemovalScope(scope: AssetRemovalScope) {
    this.removalScope = scope;
  }
  private async remove(
    command: string,
    args: Record<string, unknown>,
    cleanup?: GalleryCleanupTarget[]
  ) {
    const id = assetId(args.assetId);
    let release: AssetRelease | undefined;
    if (cleanup) release = { kind: "cleanup", targets: cleanup };
    else if (command === "remove_asset_source")
      release = { kind: "module", sourceModule: text(args.sourceModule) };
    else if (command === "remove_gallery_source")
      release = {
        kind: "generated",
        sourceModule: galleryModule(args.sourceModule),
      };
    else if (command === "set_asset_favorite")
      release = { kind: "favorite", confirmed: args.confirmDelete === true };
    const response = (result: AssetRemovalResult) => {
      switch (release?.kind) {
        case "module":
          return { deleted: result.removed, asset: result.asset };
        case "generated":
          return result.asset;
        case "favorite":
          return {
            asset: result.asset,
            requiresConfirmation: !!result.requiresConfirmation,
          };
        case "cleanup":
          return {
            sourceCount: result.sourceCount ?? 0,
            fileCount: Number(result.removed),
          };
      }
    };
    const prepare = async (): Promise<AssetRemovalWork<unknown>> => {
      const plan = (await this.manager.run("_prepare_asset_removal", {
        assetId: id,
        release,
        ...(command === "delete_asset"
          ? { relativePath: text(args.relativePath) }
          : {}),
      })) as AssetRemovalPreparation;
      if (plan.kind === "retained")
        return {
          kind: "retained",
          value: response(plan.result),
        };
      return {
        kind: "remove",
        commit: async () => {
          const result = (await this.manager.run("_finish_asset_removal", {
            ...plan.target,
          })) as AssetRemovalResult;
          return {
            removed: result.removed,
            value: response(result),
          };
        },
      };
    };
    if (this.removalScope) return this.removalScope(id, prepare);
    const plan = await prepare();
    return plan.kind === "retained" ? plan.value : (await plan.commit()).value;
  }
  private async cleanup(input: unknown) {
    if (!Array.isArray(input)) throw Error("清理目标无效");
    const groups = new Map<string, GalleryCleanupTarget[]>();
    for (const item of input) {
      const value = record(item),
        id = assetId(value.assetId);
      const targets = groups.get(id) ?? [];
      targets.push({
        assetId: id,
        sourceModule: galleryModule(value.sourceModule),
        discardedAt: text(value.discardedAt),
        deleteFile: value.deleteFile === true,
      });
      groups.set(id, targets);
    }
    const totals = { sourceCount: 0, fileCount: 0 };
    for (const [id, targets] of groups) {
      const result = (await this.remove(
        "commit_gallery_cleanup",
        { assetId: id },
        targets
      )) as typeof totals;
      totals.sourceCount += result.sourceCount;
      totals.fileCount += result.fileCount;
    }
    return totals;
  }
  transcriptionResults(): TranscriptionResultsPort {
    const run = (name: string, args: object) => {
      if (this.closing) return Promise.reject(Error("资产服务正在退出"));
      return this.manager.run(name, { ...args });
    };
    return {
      prepareDelete: (command) =>
        run("_prepare_transcription_delete", command) as ReturnType<
          TranscriptionResultsPort["prepareDelete"]
        >,
      remove: (command, target) =>
        run("_delete_transcription_result", {
          ...command,
          target,
        }) as ReturnType<TranscriptionResultsPort["remove"]>,
      cleanup: (command, target) =>
        run("_cleanup_transcription_delete", {
          ...command,
          target,
        }) as ReturnType<TranscriptionResultsPort["cleanup"]>,
      read: (assetId) =>
        run("_read_transcription_result", { assetId }) as ReturnType<
          TranscriptionResultsPort["read"]
        >,
      replay: (command) =>
        run("_replay_transcription_result", command) as ReturnType<
          TranscriptionResultsPort["replay"]
        >,
      save: (command) =>
        run("_save_transcription_result", command) as ReturnType<
          TranscriptionResultsPort["save"]
        >,
    };
  }
  run(command: string, args: Record<string, unknown> = {}) {
    if (this.closing) return Promise.reject(new Error("资产服务正在退出"));
    if (command === "commit_gallery_cleanup") return this.cleanup(args.targets);
    if (command === "set_asset_favorite" && args.favorite === false)
      return this.remove(command, args);
    if (
      ["update_asset_derived_data", "remove_asset_derived_data"].includes(
        command
      ) &&
      args.key === "transcription"
    )
      return Promise.reject(Error("请通过转写结果入口保存或删除识别内容"));
    if (
      [
        "delete_asset",
        "remove_asset_completely",
        "remove_asset_source",
        "remove_gallery_source",
      ].includes(command)
    )
      return this.remove(command, args);
    if (command === "remove_assets_completely") {
      if (!Array.isArray(args.assetIds))
        return Promise.reject(Error("资产 ID 列表无效"));
      const ids = [...new Set(args.assetIds.map(assetId))];
      return (async () => {
        const failed: string[] = [];
        for (const id of ids)
          try {
            await this.remove("remove_asset_completely", { assetId: id });
          } catch {
            failed.push(id);
          }
        return failed;
      })();
    }
    if (!commands.has(command))
      return Promise.reject(new Error("资产管理命令无效"));
    return this.manager.run(command, args);
  }
  async importVcpToolAsset(
    bytes: Uint8Array,
    originalName: string,
    plugin: string,
    signal: AbortSignal
  ) {
    signal.throwIfAborted();
    const asset = (await this.run("import_asset_from_bytes", {
      bytes,
      originalName,
      options: {
        generateThumbnail: true,
        origin: { type: "generated", source: plugin, sourceModule: "vcp-connector" },
      },
    })) as Asset;
    signal.throwIfAborted();
    const root = (await this.run("get_asset_base_path")) as string;
    return { asset, path: await assetPath(root, asset.path) };
  }
  contextCapabilities(): Pick<
    BackgroundContextHostCapabilities,
    | "manageAssets"
    | "getAssetRoot"
    | "getAssetById"
    | "importGeneratedAsset"
    | "publishTranscriptionResult"
  > {
    return {
      manageAssets: ({ command, args }) => this.run(command, args),
      getAssetRoot: async (signal) => {
        signal?.throwIfAborted();
        return (await this.run("get_asset_base_path")) as string;
      },
      getAssetById: async (id, signal) => {
        signal?.throwIfAborted();
        return (await this.run("get_asset_by_id", {
          assetId: id,
        })) as Asset | null;
      },
      importGeneratedAsset: async (request) => {
        const input = generatedAssetRequest(request);
        return (await this.run("import_asset_from_bytes", {
          bytes: Buffer.from(input.base64, "base64"),
          originalName: input.originalName,
          options: generatedAssetOptions(input.source),
        })) as Asset;
      },
      publishTranscriptionResult: async (input) => {
        if (this.closing) throw Error("资产服务正在退出");
        return (await this.manager.run("_publish_transcription", {
          ...input,
        })) as Asset;
      },
    };
  }
  async callPrivate(
    method: AssetHostMethod,
    payload: unknown
  ): Promise<unknown> {
    assertArguments(payload);
    if (method === "assets.hostRun") {
      if (
        Object.keys(payload).some((k) => !["command", "args"].includes(k)) ||
        typeof payload.command !== "string"
      )
        throw Error("资产宿主请求无效");
      assertArguments(payload.args);
      return (await this.run(payload.command, payload.args)) ?? null;
    }
    throw Error("资产宿主方法无效");
  }
  shutdown(): Promise<void> {
    this.closing = true;
    return (this.stopping ??= this.manager.shutdown());
  }
}
