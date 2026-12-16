// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { dataObject } from "../../backend/storage/json-document";
import { isMediaGeneration } from "../../shared/runtime/media-generation";
import type { ToolTaskSnapshot } from "../../shared/runtime/tools";
import {
  applicationPath,
  containedApplicationPath,
  writeAtomic,
} from "../host/application-files";
import type {
  DerivedDataInfo,
  GalleryModule,
} from "../../types/asset-management";
import {
  assetPath,
  isGalleryModule,
  type AssetStore,
  type CatalogEntry,
} from "./asset-store";

const matches = (value: unknown, query: string) =>
  typeof value === "string" && value.toLowerCase().includes(query);

export function galleryTaskOutputs(tasks: readonly ToolTaskSnapshot[]) {
  const ids = new Set<string>();
  for (const { toolId, method, status, result } of tasks) {
    if (status !== "completed") continue;
    const outputs =
      toolId === "comfyui" && method === "run"
        ? result
        : isMediaGeneration(toolId, method) && dataObject(result)
          ? result.assetIds
          : undefined;
    if (Array.isArray(outputs))
      for (const id of outputs) if (typeof id === "string") ids.add(id);
  }
  return ids;
}

/** An empty query collects explicit outputs for the one-time origin repair. */
export async function sessionOutputs(root: string, query: string) {
  const ids = new Set<string>();
  const directory = applicationPath(root, "media-generator/sessions");
  const files = await fs
    .readdir(directory, { withFileTypes: true })
    .catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return [];
    });
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith(".json")) continue;
    let session: unknown;
    try {
      const filename = await containedApplicationPath(directory, file.name);
      session = JSON.parse(await fs.readFile(filename, "utf8"));
    } catch (error) {
      // Sessions may have been deleted since readdir; one broken snapshot should not hide other results.
      if (
        error instanceof SyntaxError ||
        (error as NodeJS.ErrnoException).code === "ENOENT"
      )
        continue;
      throw error;
    }
    if (!dataObject(session) || !dataObject(session.nodes)) continue;
    for (const node of Object.values(session.nodes)) {
      if (!dataObject(node) || !dataObject(node.metadata)) continue;
      const task = node.metadata.taskSnapshot;
      if (!dataObject(task)) continue;
      const input: Record<string, unknown> = dataObject(task.input)
        ? task.input
        : {};
      if (
        query &&
        ![node.content, input.prompt, input.modelId].some((value) =>
          matches(value, query)
        )
      )
        continue;
      for (const id of [
        task.resultAssetId,
        ...(Array.isArray(task.resultAssetIds) ? task.resultAssetIds : []),
      ])
        if (typeof id === "string") ids.add(id);
      for (const asset of [
        task.resultAsset,
        ...(Array.isArray(task.resultAssets) ? task.resultAssets : []),
      ])
        if (dataObject(asset) && typeof asset.id === "string")
          ids.add(asset.id);
    }
  }
  return ids;
}

function prompts(value: unknown): string[] {
  if (!dataObject(value)) return [];
  return [value.prompt, value.revisedPrompt].flatMap((text) =>
    typeof text === "string" && text.trim() ? [text.trim().toLowerCase()] : []
  );
}

// Keep legacy text only for the lifetime of its catalog pointer. Replacing the
// catalog (restore, root switch) also drops the cached values.
const legacy = new WeakMap<DerivedDataInfo, string[]>();
async function generationTerms(store: AssetStore, entry: CatalogEntry) {
  const terms = { ...entry.generationSearch };
  const info = entry.derived?.generation;
  if (!info?.path) return terms;
  const module = isGalleryModule(info.provider)
    ? info.provider
    : "media-generator";
  if (terms[module]) return terms;
  let words = legacy.get(info);
  if (!words) {
    try {
      const file = await assetPath(store.root, info.path);
      words = prompts(JSON.parse(await fs.readFile(file, "utf8")));
    } catch (error) {
      if (
        !(error instanceof SyntaxError) &&
        (error as NodeJS.ErrnoException).code !== "ENOENT"
      )
        throw error;
      words = [];
    }
    legacy.set(info, words);
  }
  terms[module] = words;
  return terms;
}

export async function matchingModules(
  store: AssetStore,
  entry: CatalogEntry,
  modules: GalleryModule[],
  query: string,
  sessionHits?: Set<string>
) {
  const terms = await generationTerms(store, entry);
  return modules.filter(
    (module) =>
      (module === "media-generator" && sessionHits?.has(entry.id)) ||
      terms[module]?.some((word) => word.includes(query))
  );
}

/** Called inside the catalog queue, including the read BEFORE a same-day overwrite. */
export async function publishGeneration(
  store: AssetStore,
  entry: CatalogEntry,
  metadata: Record<string, unknown>
) {
  const terms = await generationTerms(store, entry);
  const provider = "media-generator";
  const updatedAt = new Date().toISOString();
  const relative = `derived/media-generator/${updatedAt.slice(0, 10)}/${entry.id}.json`;
  await writeAtomic(
    await assetPath(store.root, relative),
    JSON.stringify(metadata, null, 2)
  );
  const next = structuredClone(entry);
  next.generationSearch = {
    ...terms,
    [provider]: [
      ...new Set([...(terms[provider] ?? []), ...prompts(metadata)]),
    ],
  };
  next.derived = {
    ...next.derived,
    generation: { path: relative, provider, updatedAt },
  };
  const origin = next.origins.find(
    (item) => item.sourceModule === provider && item.type === "generated"
  );
  if (origin) origin.generatedAt = updatedAt;
  return next;
}
