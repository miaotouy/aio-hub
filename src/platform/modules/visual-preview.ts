// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isElectronRuntime } from "../core/env";
import * as electron from "../electron/visual-preview";
import * as tauri from "../native/visual-preview";

export const visualPreviewHost = isElectronRuntime() ? electron : tauri;
export function supportsVisualPreview() {
  return isElectronRuntime() || tauri.isVisualPreviewSupported();
}
