// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { shallowRef } from "vue";
import { invoke } from "@/platform/native/core";
import type { ComfyConnection } from "@/shared/runtime/comfyui";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { query } from "./comfyClient";

// 编辑器入口和媒体中心会同时留在主窗口缓存中。只共享连接目录，各自保留选择。
export const connections = shallowRef<ComfyConnection[]>([]);

export async function loadConnections() {
  connections.value = await query("connections", {});
}

export function connectionSaved(connection: ComfyConnection) {
  const next = [...connections.value];
  const index = next.findIndex(
    (c) => c.connectionId === connection.connectionId
  );
  if (index < 0) next.push(connection);
  else next[index] = connection;
  connections.value = next;
}

export function connectionRemoved(id: string) {
  connections.value = connections.value.filter((c) => c.connectionId !== id);
}

const errors = createModuleErrorHandler("comfyui/editor");
export async function openComfyEditor({
  connectionId,
  editorUrl,
  name,
}: ComfyConnection) {
  if (!editorUrl) return;
  try {
    await invoke<void>("open_comfy_editor_window", {
      connectionId,
      url: editorUrl,
      name,
    });
  } catch (error) {
    errors.error(error, `无法打开「${name}」，请检查编辑器网址和服务状态`);
  }
}
