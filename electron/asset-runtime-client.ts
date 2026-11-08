// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Asset } from "../src/types/asset-management";
import type { BackupAssetAccess, BackupAssetSource } from "./asset-manager";
import type { AssetHostRpc } from "../src/background-runtime/assets/private-protocol";
/** Host compatibility calls retain no catalog, files, import queue or domain configuration. */
export class AssetRuntimeClient {
  constructor(private readonly call: AssetHostRpc) {}
  run(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const serialized = JSON.parse(
      JSON.stringify(
        args,
        function (this: Record<string, unknown>, key, value) {
          // Buffer.toJSON runs before the replacer; inspect the original member.
          const original = this[key];
          return original instanceof Uint8Array ? Array.from(original) : value;
        }
      )
    );
    return this.call("assets.hostRun", { command, args: serialized });
  }
  async withBackupAssets<T>(
    task: (assets: BackupAssetAccess) => Promise<T>
  ): Promise<T> {
    const token = (await this.call("assets.backupBegin", null)) as string;
    const call = <R>(operation: string, args: Record<string, unknown>) =>
      this.call("assets.backupCall", { token, operation, args }) as Promise<R>;
    let result: T;
    try {
      result = await task({
        describe: (id) => call<BackupAssetSource>("describe", { id }),
        existing: (id) => call<Asset | null>("existing", { id }),
        restore: (input, sourcePath) =>
          call<Asset>("restore", {
            path: input.path,
            name: input.name,
            mimeType: input.mimeType,
            sourcePath,
          }),
      });
    } catch (error) {
      try {
        await this.call("assets.backupEnd", { token, commit: false });
      } catch (rollback) {
        throw new AggregateError(
          [error, rollback],
          "备份失败，资产结算未完成，请检查后台状态"
        );
      }
      throw error;
    }
    // The native callback may already have committed its database. Lost commit
    // acknowledgements must not trigger a new rollback decision.
    await this.call("assets.backupEnd", { token, commit: true });
    return result;
  }
}
