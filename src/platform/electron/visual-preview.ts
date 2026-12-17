// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { request } from "./client";

export function openVisualPreview(
  id: string,
  width: number,
  height: number
): Promise<void> {
  return request<void>("visual-preview.open", { id, width, height });
}

export function captureVisualPreview(id: string): Promise<string> {
  return request<string>("visual-preview.capture", { id });
}

export function closeVisualPreview(id: string): Promise<void> {
  return request<void>("visual-preview.close", { id });
}
