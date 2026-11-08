// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Host-only RPC. Renderer RPC allowlists deliberately exclude these methods. */
export const ASSET_HOST_METHODS = [
  "assets.hostRun",
  "assets.backupBegin",
  "assets.backupCall",
  "assets.backupEnd",
] as const;
export type AssetHostMethod = (typeof ASSET_HOST_METHODS)[number];
export type AssetHostRpc = (
  method: AssetHostMethod,
  payload: unknown
) => Promise<unknown>;
