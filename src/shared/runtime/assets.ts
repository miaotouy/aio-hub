// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Management operations; content delivery and document previews keep their dedicated ports. */
export const ASSET_MANAGEMENT_TOOL_ID = "asset-manager";
export const ASSET_QUERY_COMMANDS = [
  "get_asset_base_path",
  "list_all_assets",
  "get_asset_by_id",
  "list_assets_paginated",
  "list_gallery_assets",
  "preview_gallery_cleanup",
  "get_asset_stats",
  "find_duplicate_files",
] as const;
export const ASSET_TASK_COMMANDS = [
  "import_asset_from_path",
  "import_asset_from_bytes",
  "add_asset_source",
  "remove_asset_source",
  "remove_gallery_source",
  "set_asset_favorite",
  "set_gallery_discarded",
  "save_asset_generation",
  "commit_gallery_cleanup",
  "remove_asset_completely",
  "remove_assets_completely",
  "rebuild_hash_index",
  "rebuild_catalog_index",
  "save_asset_thumbnail",
  "update_audio_waveform",
  "update_asset_derived_data",
  "remove_asset_derived_data",
  // Lookup can also attach provenance to the matching asset.
  "find_asset_by_hash",
] as const;
export type AssetCommand =
  (typeof ASSET_QUERY_COMMANDS)[number] | (typeof ASSET_TASK_COMMANDS)[number];
export interface AssetManagementRequest {
  command: AssetCommand;
  args: import("./tools").ToolArguments;
}
