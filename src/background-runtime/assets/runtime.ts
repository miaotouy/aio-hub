// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { AssetManager, type BackupAssetAccess } from "./asset-manager";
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
interface BackupLease {
  token: string;
  access: BackupAssetAccess;
  actions: Promise<unknown>;
  done: Promise<unknown>;
  decision(commit: boolean): void;
  aborted: Error;
  closing: boolean;
}
/** One file/catalog owner. Backup capabilities retain its queue across private host round trips. */
export class AssetRuntime {
  readonly manager: AssetManager;
  private leases = new Map<string, BackupLease>();
  private finished = new Map<
    string,
    { commit: boolean; done: Promise<void> }
  >();
  private closing = false;
  private stopping?: Promise<void>;
  constructor(root: string, ports: AssetStoragePorts) {
    this.manager = new AssetManager({ root, ...ports });
  }
  run(command: string, args: Record<string, unknown> = {}) {
    if (this.closing) return Promise.reject(new Error("资产服务正在退出"));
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
    if (method === "assets.backupBegin") {
      if (payload !== null) throw Error("备份租约参数无效");
      return this.beginBackup();
    }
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
    if (typeof payload.token !== "string") throw Error("备份租约无效");
    if (method === "assets.backupEnd") {
      if (
        typeof payload.commit !== "boolean" ||
        Object.keys(payload).some((k) => !["token", "commit"].includes(k))
      )
        throw Error("备份结算参数无效");
      await this.endBackup(payload.token, payload.commit);
      return null;
    }
    if (
      method !== "assets.backupCall" ||
      Object.keys(payload).some(
        (k) => !["token", "operation", "args"].includes(k)
      )
    )
      throw Error("资产宿主方法无效");
    assertArguments(payload.args);
    const lease = this.leases.get(payload.token);
    if (this.closing || !lease || lease.closing) throw Error("备份租约已结束");
    const { operation, args } = payload;
    const call = async () => {
      switch (operation) {
        case "describe":
        case "existing":
          if (
            typeof args.id !== "string" ||
            Object.keys(args).some((k) => k !== "id")
          )
            throw Error("备份资产标识无效");
          return lease.access[operation](args.id);
        case "restore":
          if (
            Object.keys(args).some(
              (k) => !["path", "name", "mimeType", "sourcePath"].includes(k)
            ) ||
            ![args.path, args.name, args.mimeType, args.sourcePath].every(
              (v) => typeof v === "string"
            )
          )
            throw Error("备份资产导入参数无效");
          return lease.access.restore(
            {
              path: args.path as string,
              name: args.name as string,
              mimeType: args.mimeType as string,
            },
            args.sourcePath as string
          );
        default:
          throw Error("备份资产操作无效");
      }
    };
    const action = lease.actions.catch(() => {}).then(call);
    lease.actions = action;
    return action;
  }
  private beginBackup(): Promise<string> {
    if (this.closing) return Promise.reject(new Error("资产服务正在退出"));
    let resolve!: (token: string) => void, reject!: (error: unknown) => void;
    const ready = new Promise<string>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const job = this.manager.withBackupAssets(async (access) => {
      if (this.closing) throw Error("资产服务正在退出");
      const aborted = new Error("备份操作已终止");
      let decision!: (commit: boolean) => void;
      const outcome = new Promise<void>((yes, no) => {
        decision = (commit) => (commit ? yes() : no(aborted));
      });
      const token = randomUUID();
      const lease: BackupLease = {
        token,
        access,
        actions: Promise.resolve(),
        done: job,
        decision,
        aborted,
        closing: false,
      };
      this.leases.set(token, lease);
      resolve(token);
      try {
        await outcome;
      } finally {
        this.leases.delete(token);
      }
    });
    void job.catch(reject);
    return ready;
  }
  private endBackup(token: string, commit: boolean): Promise<void> {
    const finished = this.finished.get(token);
    if (finished)
      return finished.commit === commit
        ? finished.done
        : Promise.reject(new Error("备份租约已按另一结果结算"));
    const lease = this.leases.get(token);
    if (!lease) return Promise.reject(new Error("备份租约无效或后台已重启"));
    lease.closing = true;
    const done = (async () => {
      await lease.actions.catch(() => {});
      lease.decision(commit);
      try {
        await lease.done;
      } catch (error) {
        if (commit || error !== lease.aborted) throw error;
      }
    })();
    this.finished.set(token, { commit, done });
    // Bounded idempotent terminal acknowledgements contain no asset payloads.
    while (this.finished.size > 64)
      this.finished.delete(this.finished.keys().next().value!);
    return done;
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    const finishes = [...this.leases.keys()].map((token) =>
      this.endBackup(token, false)
    );
    this.stopping = (async () => {
      const settled = await Promise.allSettled([
        ...finishes,
        this.manager.shutdown(),
      ]);
      const failure = settled.find((result) => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
    })();
    return this.stopping;
  }
}
