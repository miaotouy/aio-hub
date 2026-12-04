// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { h, ref } from "vue";
import { customMessage } from "@/utils/customMessage";
import { open, save } from "@/platform/native/dialog";
import { join } from "@/platform/native/path";
import { backendToolsClient } from "@/services/backend-tools-client";
import {
  AGENT_EXPORT_TOOL,
  agentExportBaseName,
  type AgentExportOptions,
  type AgentExportPreview,
} from "@/shared/runtime/agent-exports";
import type { ChatAgent } from "../../../shared/agents/types";
export interface ExportAgentsOptions extends AgentExportOptions {
  previewImage?: File | string;
}
const errorHandler = createModuleErrorHandler(
  "agent-manager/agentExportService"
);
const MAX_PREVIEW = 16 * 1024 * 1024;
async function previewInput(
  image: File | string | undefined,
  agents: ChatAgent[]
): Promise<AgentExportPreview> {
  if (!image) throw Error("请选择导出预览图");
  if (typeof image === "string" && !/^(?:https?:|blob:|\/)/i.test(image)) {
    if (agents.length !== 1) throw Error("请选择自定义预览图");
    return { kind: "avatar", agentId: agents[0].id };
  }
  let bytes: Uint8Array;
  if (typeof image !== "string") {
    if (image.size > MAX_PREVIEW) throw Error("预览图需在 16 MiB 以内");
    bytes = new Uint8Array(await image.arrayBuffer());
  } else {
    // Browser-owned URLs are UI-selected preview input; private Agent paths are read by the backend.
    const response = await fetch(image, { signal: AbortSignal.timeout(30000) });
    if (!response.ok || !response.body)
      throw Error("预览图无法读取，请重新选择图片");
    const reader = response.body.getReader(),
      chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > MAX_PREVIEW) throw Error("预览图需在 16 MiB 以内");
        chunks.push(chunk.value);
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
    bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  }
  if (!bytes.length) throw Error("预览图为空，请重新选择图片");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return { kind: "bytes", data: btoa(binary) };
}
/** The window selects a destination and observes; accepted export work belongs to the backend task. */
export async function exportAgents(
  agents: ChatAgent[],
  options: ExportAgentsOptions
): Promise<void> {
  try {
    if (!agents.length) {
      customMessage.warning("没有选择要导出的智能体");
      return;
    }
    if (agents.some((agent) => !agent.repositoryRevision))
      throw Error("请重新加载智能体后导出");
    const type = options.exportType ?? "zip",
      format = options.format ?? "json";
    const base = agentExportBaseName(
      agents.map((a) => a.displayName || a.name)
    );
    let destination: string | null;
    if (type === "folder" || (type === "file" && agents.length > 1)) {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "选择导出目录",
      });
      if (!selected || Array.isArray(selected)) return;
      destination = type === "folder" ? await join(selected, base) : selected;
    } else {
      const extension = type === "file" ? format : type;
      destination = await save({
        defaultPath: base + ".agent." + extension,
        filters: [
          {
            name: "Agent Export " + extension.toUpperCase(),
            extensions: [extension],
          },
        ],
      });
    }
    if (!destination) return;
    const preview =
      type === "png"
        ? await previewInput(options.previewImage, agents)
        : undefined;
    const operationId = crypto.randomUUID();
    const command = {
      operationId,
      toolId: AGENT_EXPORT_TOOL,
      method: "export",
      args: {
        agents: agents.map((a) => ({
          id: a.id,
          expectedRevision: a.repositoryRevision!,
        })),
        destination,
        includeAssets: options.includeAssets,
        includeWorldbooks: options.includeWorldbooks ?? false,
        embedWorldbooks: options.embedWorldbooks ?? false,
        separateFolders: options.separateFolders ?? false,
        ...(options.legacyMessageContent ? { legacyMessageContent: true } : {}),
        format,
        exportType: type,
        ...(preview ? { preview } : {}),
      },
    };
    let accepted;
    try {
      accepted = await backendToolsClient.submit(command);
    } catch (error) {
      accepted = await backendToolsClient
        .findTask(operationId)
        .catch(() => null);
      if (!accepted) throw error;
    }
    const progress = ref("正在导出智能体…");
    const notice = customMessage.info({
      message: () => h("span", progress.value),
      duration: 0,
      showClose: true,
    });
    try {
      const task = await backendToolsClient.waitForTask(accepted.id, {
        onProgress: (task) => {
          const value = task.progress?.value;
          progress.value =
            (task.progress?.message ?? "正在导出智能体…") +
            (value === undefined ? "" : ` ${Math.round(value * 100)}%`);
        },
      });
      if (task.status === "cancelled") {
        customMessage.info("导出已取消");
        return;
      }
      if (task.status !== "completed")
        throw Error(task.error?.message ?? "导出中断，请重新导出");
      customMessage.success(
        "成功导出 " + agents.length + " 个智能体\n" + destination
      );
    } finally {
      notice.close();
    }
  } catch (error) {
    errorHandler.error(error as Error, "导出智能体失败", {
      context: { agentCount: agents.length },
    });
  }
}
