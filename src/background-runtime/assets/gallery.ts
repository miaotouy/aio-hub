// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  AssetOrigin,
  GalleryModule,
  GalleryView,
  GalleryPage,
  GalleryCleanupPreview,
  GalleryCleanupTarget,
} from "../../types/asset-management";
import {
  assetTypes,
  galleryModule,
  isGalleryModule,
  text,
  type AssetStore,
  type CatalogEntry,
} from "./asset-store";
import { matchingModules, sessionOutputs } from "./gallery-history";
import type { AssetHost } from "./asset-manager";

type Source = AssetOrigin & { sourceModule: GalleryModule };
interface Row {
  entry: CatalogEntry;
  sources: Source[];
  time: number;
}
const modules: GalleryModule[] = ["media-generator", "comfyui"];
const generated = (source: AssetOrigin): source is Source =>
  source.type === "generated" && isGalleryModule(source.sourceModule);

/** Only the old module-only deduplication collision can have swallowed a generated origin. */
export async function repairGalleryOrigins(store: AssetStore, host: AssetHost) {
  const candidates = [...store.entries.values()].filter(
    (entry) =>
      !entry.galleryOriginsChecked &&
      entry.origins.some(
        (item) =>
          item.type !== "generated" && isGalleryModule(item.sourceModule)
      )
  );
  if (!candidates.length) return;
  const entries = new Map(store.entries),
    changed: CatalogEntry[] = [];
  const outputs = new Map<GalleryModule, Set<string>>();
  for (const entry of candidates) {
    const next = structuredClone(entry);
    for (const module of modules) {
      if (
        !entry.origins.some((item) => item.sourceModule === module) ||
        entry.origins.some(
          (item) => item.sourceModule === module && item.type === "generated"
        )
      )
        continue;
      if (!outputs.has(module)) {
        const ids = (await host.galleryOutputs?.(module)) ?? new Set<string>();
        if (module === "media-generator")
          for (const id of await sessionOutputs(host.root, "")) ids.add(id);
        outputs.set(module, ids);
      }
      if (outputs.get(module)!.has(entry.id))
        next.origins.push({
          type: "generated",
          sourceModule: module,
          source: "",
        });
    }
    next.galleryOriginsChecked = true;
    entries.set(entry.id, next);
    if (next.origins.length !== entry.origins.length) changed.push(next);
  }
  await store.save(entries);
  for (const entry of changed)
    host.emit("asset-updated", await store.asset(entry));
}

async function rows(
  store: AssetStore,
  root: string,
  args: Record<string, unknown>,
  view: GalleryView
) {
  const module =
    args.sourceModule === undefined || args.sourceModule === "all"
      ? undefined
      : galleryModule(args.sourceModule);
  const type = args.filterType;
  if (
    type !== undefined &&
    type !== "all" &&
    !assetTypes.some((value) => value === type)
  )
    throw Error("媒体类型无效");
  const query = text(args.searchQuery ?? "")
    .trim()
    .toLowerCase();
  const result: Row[] = [];
  let sessionHits: Set<string> | undefined;
  for (const entry of store.entries.values()) {
    if (type && type !== "all" && type !== entry.assetType) continue;
    if (view === "favorites" && !entry.favoritedAt) continue;
    let sources = entry.origins
      .filter(generated)
      .filter(
        (item) =>
          (!module || item.sourceModule === module) &&
          (view === "favorites" ||
            !!item.discardedAt === (view === "discarded"))
      );
    if (!sources.length && (view !== "favorites" || module)) continue;
    if (query && !entry.name.toLowerCase().includes(query)) {
      const scope =
        view === "favorites" && !module
          ? modules
          : sources.map((source) => source.sourceModule);
      if (scope.includes("media-generator"))
        sessionHits ??= await sessionOutputs(root, query);
      const matched = await matchingModules(
        store,
        entry,
        scope,
        query,
        sessionHits
      );
      if (!matched.length) continue;
      sources = sources.filter((source) =>
        matched.includes(source.sourceModule)
      );
    }
    // In the discarded view each source is independently selectable and searchable.
    for (const group of view === "discarded"
      ? sources.map((source) => [source])
      : [sources]) {
      const time =
        view === "favorites"
          ? Date.parse(entry.favoritedAt!)
          : Math.max(
              ...group.map((source) =>
                Date.parse(source.generatedAt ?? entry.createdAt)
              )
            );
      result.push({ entry, sources: group, time });
    }
  }
  return result;
}

export async function galleryPage(
  store: AssetStore,
  root: string,
  args: Record<string, unknown>
): Promise<GalleryPage> {
  const { page, pageSize, view = "active" } = args;
  if (
    typeof page !== "number" ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    typeof pageSize !== "number" ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    (view !== "active" && view !== "favorites" && view !== "discarded")
  )
    throw Error("画廊分页参数无效");
  const matches = await rows(store, root, args, view);
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  matches.sort(
    (a, b) =>
      b.time - a.time ||
      compare(a.entry.id, b.entry.id) ||
      compare(
        a.sources[0]?.sourceModule ?? "",
        b.sources[0]?.sourceModule ?? ""
      )
  );
  const start = (page - 1) * pageSize,
    totalPages = Math.ceil(matches.length / pageSize);
  const items = await Promise.all(
    matches.slice(start, start + pageSize).map(async ({ entry, sources }) => ({
      ...(await store.asset(entry)),
      matchedSources: sources.map((source) => source.sourceModule),
    }))
  );
  return {
    items,
    totalItems: matches.length,
    totalPages,
    page,
    hasMore: page < totalPages,
  };
}

export async function previewCleanup(
  store: AssetStore,
  root: string,
  args: Record<string, unknown>
): Promise<GalleryCleanupPreview> {
  const groups = new Map<CatalogEntry, GalleryCleanupTarget[]>();
  for (const {
    entry,
    sources: [source],
  } of await rows(store, root, args, "discarded")) {
    if (entry.favoritedAt) continue;
    const targets = groups.get(entry) ?? [];
    targets.push({
      assetId: entry.id,
      sourceModule: source.sourceModule,
      discardedAt: source.discardedAt!,
      deleteFile: false,
    });
    groups.set(entry, targets);
  }
  let fileCount = 0;
  for (const [entry, targets] of groups) {
    if (entry.origins.length !== targets.length) continue;
    fileCount++;
    for (const target of targets) target.deleteFile = true;
  }
  const targets = [...groups.values()].flat();
  return { targets, sourceCount: targets.length, fileCount };
}
