// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Stable text markers shared by the editor and backend attachment processing. */
export function generateAssetPlaceholder(assetId: string): string {
  return `【file::${assetId}】`;
}
export function generateUploadingPlaceholder(tempId: string): string {
  return `【file::uploading:${tempId}】`;
}
