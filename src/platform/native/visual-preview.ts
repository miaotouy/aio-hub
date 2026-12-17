// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isTauriRuntime } from "../core/env";
import { invoke } from "./core";
import { platform } from "./os";

export function isVisualPreviewSupported(): boolean {
  return isTauriRuntime() && platform() === "windows";
}

export function openVisualPreview(
  id: string,
  width: number,
  height: number
): Promise<void> {
  return invoke<void>("open_visual_preview", { id, width, height });
}

export function captureVisualPreview(id: string): Promise<string> {
  return invoke<string>("capture_visual_preview", { id });
}

export function closeVisualPreview(id: string): Promise<void> {
  return invoke<void>("close_visual_preview", { id });
}
