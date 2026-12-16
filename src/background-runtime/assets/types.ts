// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { AssetMetadata } from "../../types/asset-management";
export interface AssetInspection {
  metadata: AssetMetadata;
  thumbnail?: Uint8Array;
}
export type AssetStoragePorts = Pick<
  import("./asset-manager").AssetHost,
  "trashItem" | "inspectMedia" | "emit" | "galleryOutputs"
>;
export const ASSET_EVENTS = [
  "asset-import-progress",
  "asset-imported",
  "asset-updated",
  "asset-deleted",
  "rebuild-index-progress",
] as const;
