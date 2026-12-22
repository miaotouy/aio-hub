// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { cloneDeep } from "lodash-es";
import { convertFileSrc } from "@/platform/native/core";
import { backendAgentsClient } from "@/services/backend-agents-client";
import { agentResourceReferences } from "@/shared/agents/resource-references";
import type { AgentAsset, AgentEditData } from "@/shared/agents/types";
import {
  AGENT_ASSET_MAX_BYTES,
  type AgentPrivateAssetInfo,
} from "@/shared/runtime/agent-assets";
import { agentExportName } from "@/shared/runtime/agent-exports";
import { inferMimeTypeFromExtension } from "@/utils/fileTypeMetadata";
import { createModuleLogger } from "@/utils/logger";
import {
  AGENT_ASSET_DRAFT_PREFIX,
  registerAgentAssetDraftPreview,
} from "../utils/agentAssetUtils";
import {
  getAgentPrivateAssetVersion,
  importAgentPrivateAsset,
  inspectAgentAssetSource,
  recycleAgentPrivateAssets,
} from "./agentPrivateAssetClient";

const logger = createModuleLogger("agent-manager/asset-draft");
const slashes = (path: string) => path.replace(/\\/g, "/");

function assetType(mimeType: string): AgentAsset["type"] {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return "file";
}

interface StagedAsset {
  fileName: string;
  handle: string;
  input: File | string;
  sourceVersion?: string;
  url: string;
  releasePreview(): void;
  publication?: Promise<AgentPrivateAssetInfo>;
}

export function createAgentAssetDraft(agentId: string) {
  const staged = new Map<string, StagedAsset>();
  const handles = new Set<string>();
  const removals = new Map<string, string>();
  const publications = new Map<string, string>();
  const appdataPrefixes = ["agent-manager", "llm-chat"].map(
    (tool) => `appdata://${tool}/agents/${agentId.toLowerCase()}/`
  );
  let disposed = false;

  function referenceKey(path: string) {
    const normalized = slashes(path.trim()).toLowerCase();
    const prefix = appdataPrefixes.find((base) => normalized.startsWith(base));
    return prefix
      ? normalized.slice(prefix.length).split("?", 1)[0]
      : normalized;
  }

  function assertOpen() {
    if (disposed) throw Error("角色文件草稿已关闭");
  }

  async function stage(
    fileName: string,
    input: File | string,
    group: string,
    current: AgentAsset[]
  ): Promise<AgentAsset> {
    assertOpen();
    const source =
      typeof input === "string"
        ? await inspectAgentAssetSource(fileName, input)
        : {
            path: undefined,
            version: undefined,
            size: input.size,
            mimeType: input.type || inferMimeTypeFromExtension(fileName),
          };
    const { size, mimeType } = source;
    assertOpen();
    if (size > AGENT_ASSET_MAX_BYTES) throw Error("资产需在 256 MiB 以内");

    const dot = fileName.lastIndexOf(".");
    const base = agentExportName(dot > 0 ? fileName.slice(0, dot) : fileName);
    const used = new Set(current.map((asset) => asset.id));
    let handle = base;
    for (let index = 1; used.has(handle) || handles.has(handle); index++)
      handle = `${base}-${index}`;

    const entryId = crypto.randomUUID();
    const path = AGENT_ASSET_DRAFT_PREFIX + entryId;
    const url =
      typeof input === "string"
        ? convertFileSrc(source.path ?? input)
        : URL.createObjectURL(
            input.type ? input : input.slice(0, input.size, mimeType)
          );
    const unregister = registerAgentAssetDraftPreview(path, url);
    staged.set(path, {
      fileName,
      handle,
      input,
      sourceVersion: source.version,
      url,
      releasePreview() {
        unregister();
        if (typeof input !== "string") URL.revokeObjectURL(url);
      },
    });
    handles.add(handle);
    return {
      entryId,
      id: handle,
      path,
      filename: fileName,
      type: assetType(mimeType),
      size,
      mimeType,
      usage: "inline",
      group,
    };
  }

  function preview(path: string): string | undefined {
    return staged.get(path)?.url;
  }

  function publish(path: string) {
    const item = staged.get(path);
    if (!item) throw Error("待添加文件已失效，请重新选择文件");
    return (item.publication ??= importAgentPrivateAsset(
      agentId,
      item.fileName,
      item.input,
      item.handle,
      item.sourceVersion
    )
      .then((info) => {
        assertOpen();
        if (info.version) publications.set(info.path, info.version);
        if (info.thumbnailPath && info.thumbnailVersion)
          publications.set(info.thumbnailPath, info.thumbnailVersion);
        if (info.warning) logger.warn(info.warning);
        return info;
      })
      .catch((error) => {
        item.publication = undefined;
        throw error;
      }));
  }

  async function prepare(data: AgentEditData): Promise<AgentEditData> {
    assertOpen();
    const prepared = cloneDeep(data);
    const references = agentResourceReferences(prepared);
    const replacements = new Map<string, AgentPrivateAssetInfo>();
    for (const { value } of references) {
      if (
        value.startsWith(AGENT_ASSET_DRAFT_PREFIX) &&
        !replacements.has(value)
      )
        replacements.set(value, await publish(value));
    }
    assertOpen();
    for (const asset of prepared.assets ?? []) {
      const info = replacements.get(asset.path);
      if (!info) continue;
      asset.size = info.size;
      asset.mimeType = info.mimeType;
      asset.type = assetType(info.mimeType);
      asset.thumbnailPath ??= info.thumbnailPath;
    }
    for (const { value, set } of references) {
      const info = replacements.get(value);
      if (info) set(info.path);
    }
    return prepared;
  }

  async function markRemoval(asset: AgentAsset): Promise<void> {
    assertOpen();
    handles.add(asset.id);
    const path = slashes(asset.path);
    if (!path.startsWith("assets/") || path.startsWith("assets/.")) return;

    const paths = [path];
    const thumbnail = asset.thumbnailPath && slashes(asset.thumbnailPath);
    if (thumbnail?.startsWith("assets/") && thumbnail !== path)
      paths.push(thumbnail);
    const versions = await Promise.all(
      paths.map((path) => getAgentPrivateAssetVersion(agentId, path))
    );
    assertOpen();
    paths.forEach((path, index) => {
      const version = versions[index];
      if (version) removals.set(path, version);
    });
  }

  async function finish(saved: AgentEditData): Promise<void> {
    assertOpen();
    const referenced = new Set(
      agentResourceReferences(saved).map(({ value }) => referenceKey(value))
    );
    const candidates = [...new Map([...publications, ...removals])]
      .filter(([path]) => !referenced.has(referenceKey(path)))
      .map(([path, version]) => ({ path, version }));
    if (!candidates.length) return;

    // Another editor can save after this editor's write receipt.
    const latest = await backendAgentsClient.get(agentId);
    if (latest)
      for (const { value } of agentResourceReferences(latest))
        referenced.add(referenceKey(value));
    assertOpen();
    const unused = candidates.filter(
      ({ path }) => !referenced.has(referenceKey(path))
    );
    const failures: string[] = [];
    for (let index = 0; index < unused.length; index += 256) {
      const { removed, failed } = await recycleAgentPrivateAssets(
        agentId,
        unused.slice(index, index + 256)
      );
      for (const path of removed) {
        removals.delete(path);
        publications.delete(path);
      }
      for (const { path, message } of failed)
        failures.push(`${path}：${message}`);
    }
    if (failures.length)
      throw Error(`部分资产未能移入回收站：\n${failures.join("\n")}`);
  }

  function dispose(): void {
    disposed = true;
    for (const item of staged.values()) item.releasePreview();
    staged.clear();
    handles.clear();
    removals.clear();
    publications.clear();
  }

  return { stage, preview, prepare, markRemoval, finish, dispose };
}

export type AgentAssetDraft = ReturnType<typeof createAgentAssetDraft>;
