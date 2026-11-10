// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { AssetManager } from "./asset-manager";
import type { TranscriptionResultsPort } from "../../shared/transcription/results";
import type { AssetStoragePorts } from "./types";
import {
  ASSET_QUERY_COMMANDS,
  ASSET_TASK_COMMANDS,
} from "../../shared/runtime/assets";
import type { Asset } from "../../types/asset-management";
import type { BackgroundContextHostCapabilities } from "../host/capabilities";
import {
  generatedAssetRequest,
  generatedAssetOptions,
} from "../host/generated-assets";
import { assertArguments } from "../../backend/tools/types";
import type { AssetHostMethod } from "./private-protocol";
const commands: ReadonlySet<string> = new Set([
  ...ASSET_QUERY_COMMANDS,
  ...ASSET_TASK_COMMANDS,
  "get_asset_binary",
  "get_asset_base64",
  "read_text_file",
  "delete_asset",
  "convert_legacy_document",
]);
/** One file/catalog owner shared by management, generation and in-process backup orchestration. */
export class AssetRuntime {
  readonly manager: AssetManager;
  private closing = false;
  private stopping?: Promise<void>;
  constructor(root: string, ports: AssetStoragePorts) {
    this.manager = new AssetManager({ root, ...ports });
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
    if (
      ["update_asset_derived_data", "remove_asset_derived_data"].includes(
        command
      ) &&
      args.key === "transcription"
    )
      return Promise.reject(Error("请通过转写结果入口保存或删除识别内容"));
    if (!commands.has(command))
      return Promise.reject(new Error("资产管理命令无效"));
    return this.manager.run(command, args);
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
