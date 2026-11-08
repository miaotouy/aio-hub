// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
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
}
