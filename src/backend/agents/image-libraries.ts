// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import {
  applicationPath,
  containedApplicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import {
  imageLibraryDirectory,
  profileLibrary,
  isImageLibrary,
  PUBLIC_LIBRARY,
  batchReceipt,
  type AssetCatalog,
  type RestoreSelection,
  type TrashBatch,
  type LibraryEdit,
  type LibraryAddition,
} from "../../shared/agents/library";
import type { AgentAsset, ChatAgent } from "../../shared/agents/types";
import {
  effectiveAssetGroup,
  buildLibraryAssetRef,
} from "../../shared/agents/asset-refs";
import { assetGroupIdIssue } from "../../shared/agents/assetGroupId";
import { AGENT_ASSET_MAX_BYTES } from "../../shared/runtime/agent-assets";
import type { ToolMethod, ToolCallContext } from "../tools/types";
import { ToolRuntimeError } from "../tools/types";
import type { JsonValue, ToolArguments } from "../../shared/runtime/tools";
import {
  captureTrash,
  libraryFile,
  recoverBatch,
  trashPaths,
} from "./asset-trash";
import type { AgentPrivateAssets } from "./private-assets";
import type { AgentRepository } from "./repository";
import type { UserProfileRepository } from "../user-profiles/repository";
import { FileOperationLanes } from "../file-operator/lanes";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/image-libraries");
const imagePattern = /\.(png|jpe?g|webp|avif|bmp|gif)$/i;
type Catalog = AssetCatalog & { trash?: TrashBatch[] };
type Index = Record<string, Catalog>;
function fail(message: string): never {
  throw new ToolRuntimeError("LIBRARY_EDIT_FAILED", message);
}
function required(value: unknown) {
  if (typeof value !== "string" || !value.trim())
    fail("请选择素材库和有效目标");
  return value.trim();
}
function ensureGroup(lib: Catalog, id: string) {
  if (id === "default" || lib.assetGroups?.some((g) => g.id === id)) return;
  const problem = assetGroupIdIssue(id);
  if (problem) fail(problem);
  (lib.assetGroups ??= []).push({ id, uid: randomUUID(), displayName: id });
}
function checkNames(lib: Catalog) {
  const keys = new Set<string>();
  for (const a of lib.assets ?? []) {
    const key = JSON.stringify([effectiveAssetGroup(a, lib), a.id]);
    if (keys.has(key))
      fail("目标分组已有「" + a.id + "」，请改名或选择其他分组");
    keys.add(key);
  }
}
async function optional<T>(task: Promise<T>, fallback: T) {
  try {
    return await task;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw e;
  }
}

export class ImageLibraries {
  private lanes = new FileOperationLanes();
  private lifetime = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private cleaning?: Promise<void>;
  constructor(
    private root: string,
    private agents: AgentRepository,
    private profiles: UserProfileRepository,
    private changed?: () => void,
    private trashItem?: (file: string) => Promise<void>
  ) {}
  private async transaction<T>(
    action: (index: Index, save: () => Promise<void>) => Promise<T>
  ) {
    const file = applicationPath(
      this.root,
      "llm-chat/materials/libraries.json"
    );
    return this.lanes.run([file], this.lifetime.signal, async () => {
      const index = JSON.parse(
        await optional(fs.readFile(file, "utf8"), "{}")
      ) as Index;
      return action(index, async () => {
        await writeAtomic(file, JSON.stringify(index));
        try {
          this.changed?.();
        } catch (error) {
          logger.warn("图库已保存，通知窗口失败", { error });
        }
      });
    });
  }
  private async register(index: Index, owners: { id: string; name: string }[]) {
    const missing = new Map<string, string | undefined>(
      owners.filter((o) => !index[o.id]).map((o) => [o.id, undefined])
    );
    if (missing.size) await this.agents.reserveLibraryCodes(missing);
    let dirty = false;
    for (const { id, name } of owners) {
      if (index[id]?.name === name) continue;
      index[id] ??= {
        id,
        name,
        shortId: missing.get(id),
        assets: [],
        assetGroups: [],
      };
      index[id].name = name;
      dirty = true;
    }
    return dirty;
  }
  async identities(): Promise<
    Pick<ChatAgent, "id" | "shortId" | "name" | "displayName">[]
  > {
    const { profiles } = await this.profiles.list();
    const owners = [
      { id: PUBLIC_LIBRARY, name: "公共图库" },
      ...profiles.map((p) => ({
        id: profileLibrary(p.id),
        name: p.displayName || p.name,
      })),
    ];
    const images = await this.transaction(async (index, save) => {
      if (await this.register(index, owners)) await save();
      return owners.map((o) => ({ ...o, shortId: index[o.id].shortId! }));
    });
    return [...images, ...(await this.agents.listAssetIdentities())];
  }
  async viewer(id: string) {
    const lib = await this.get(id);
    if (
      lib &&
      (isImageLibrary(id) ||
        lib.toolCallConfig?.toolSettings?.["agent-assets"]?.allLibraries ===
          true)
    )
      lib.assetLibraries = (await this.identities())
        .filter((x) => x.id !== id)
        .map((x) => ({ agentId: x.id, shortId: x.shortId }));
    return lib;
  }
  async resolveUser(id?: string | null) {
    if (id === null) return null;
    const p = id ? await this.profiles.get(id) : await this.profiles.resolve();
    return p ? profileLibrary(p.id) : null;
  }
  async find(code: string) {
    const found = (await this.identities()).filter((i) => i.shortId === code);
    if (found.length !== 1) fail("素材库已移除或短码无效，请重新查询");
    return found[0].id;
  }
  async get(id: string) {
    if (!isImageLibrary(id)) return this.agents.get(id);
    if (id !== PUBLIC_LIBRARY && !(await this.profiles.get(id.slice(8))))
      return null;
    const { trash, ...view } = await this.withLibrary(id, async (lib) => lib);
    return view as ChatAgent;
  }
  private async withLibrary<T>(
    id: string,
    action: (lib: Catalog, created: (file: string) => void) => Promise<T>,
    actor?: string,
    deleted = false
  ) {
    if (!isImageLibrary(id)) fail("请选择图库");
    return this.transaction(async (index, save) => {
      const profile =
        id === PUBLIC_LIBRARY ? null : await this.profiles.get(id.slice(8));
      if (id !== PUBLIC_LIBRARY && !profile && !(deleted && index[id]))
        fail("用户档案已移除");
      const name =
        profile?.displayName || profile?.name || index[id]?.name || "公共图库";
      let dirty = await this.register(index, [{ id, name }]);
      const lib = index[id];
      const dir = await containedApplicationPath(
        this.root,
        imageLibraryDirectory(id)
      );
      const files = await optional(
        fs.readdir(dir, { withFileTypes: true }),
        []
      );
      const names = new Set(
        files
          .filter((f) => f.isFile() && imagePattern.test(f.name))
          .map((f) => f.name)
      );
      const assets = (lib.assets ??= []);
      lib.assets = assets.filter((a) => names.has(a.path));
      dirty ||= assets.length !== lib.assets.length;
      for (const a of lib.assets) names.delete(a.path);
      for (const b of lib.trash ?? [])
        for (const i of b.items)
          for (const path of trashPaths(i)) names.delete(path);
      for (const filename of names) {
        let handle = filename;
        for (let n = 2; lib.assets.some((a) => a.id === handle); n++)
          handle = filename + " (" + n + ")";
        lib.assets.push({
          entryId: randomUUID(),
          type: "image",
          group: "default",
          id: handle,
          filename,
          legacyFilename: filename,
          path: filename,
        });
        dirty = true;
      }
      const before = actor ? structuredClone(lib) : undefined;
      const created: string[] = [];
      try {
        const result = await action(lib, (file) => {
          created.push(file);
        });
        if (before) {
          checkNames(lib);
          const batch = await captureTrash(this.root, before, lib, actor);
          if (batch) {
            (lib.trash ??= []).push(batch);
            if (result && typeof result === "object")
              Object.assign(result, { trash: batchReceipt(batch) });
          }
        }
        if (dirty || actor) {
          lib.repositoryRevision = (lib.repositoryRevision ?? 0) + 1;
          await save();
        }
        return result;
      } catch (error) {
        for (const file of created)
          await fs
            .unlink(file)
            .catch((cause) => logger.warn("清理未入库的图片失败", { cause }));
        throw error;
      }
    });
  }
  async readImage(id: string, asset: AgentAsset, signal: AbortSignal) {
    const file = await libraryFile(this.root, id, asset.path);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || !stat.size || stat.size > AGENT_ASSET_MAX_BYTES)
      fail("图片已移除或大小超限");
    const bytes = await fs.readFile(file, { signal });
    const { fileTypeFromBuffer } = await import("file-type");
    const kind = await fileTypeFromBuffer(bytes);
    if (!kind?.mime.startsWith("image/")) fail("无法识别图片");
    return { bytes, mimeType: kind.mime, extension: kind.ext };
  }
  async updateEntries<T>(
    id: string,
    expectedRevision: number | undefined,
    actor: string,
    update: (
      lib: AssetCatalog,
      replace: (entry: AgentAsset, bytes: Buffer) => Promise<void>
    ) => Promise<T>
  ) {
    return this.withLibrary(
      id,
      async (lib, createdFile) => {
        if (expectedRevision !== lib.repositoryRevision)
          fail("图库已变化，请重新查询后操作");
        return update(lib, async (entry, bytes) => {
          await this.storeImage(lib, entry, bytes, createdFile);
          delete entry.thumbnailPath;
        });
      },
      actor
    );
  }

  async collectImages(
    id: string,
    images: { entry: AgentAsset; bytes: Buffer }[],
    actor: string,
    expectedRevision: number | undefined,
    signal: AbortSignal
  ) {
    return this.withLibrary(
      id,
      async (lib, createdFile) => {
        if (expectedRevision !== lib.repositoryRevision)
          fail("图库已变化，请重新查询后操作");
        const items = [];
        const cache = new Map<string, { size: number; digest?: string }>();
        for (const [index, { entry, bytes }] of images.entries()) {
          signal.throwIfAborted();
          try {
            const existing = await this.storeImage(
              lib,
              entry,
              bytes,
              createdFile,
              { action: "add", name: entry.id },
              cache
            );
            const saved = existing ?? entry;
            items.push({
              status: existing ? "existing" : "created",
              ref: buildLibraryAssetRef(saved, lib, lib.shortId),
              name: saved.id,
              group: saved.group ?? "default",
            });
          } catch (error) {
            if (error instanceof ToolRuntimeError)
              fail(`第 ${index + 1} 项：${error.message}`);
            throw error;
          }
        }
        signal.throwIfAborted();
        return { status: "collected", count: items.length, items };
      },
      actor
    );
  }

  async validateImage(bytes: Buffer) {
    if (bytes.length > AGENT_ASSET_MAX_BYTES) fail("图片超过大小限制");
    const { fileTypeFromBuffer } = await import("file-type");
    const kind = await fileTypeFromBuffer(bytes).catch(() => undefined);
    if (!kind || !imagePattern.test("." + kind.ext))
      fail("图库支持 PNG、JPEG、WebP、AVIF、BMP 和 GIF 图片");
    return kind;
  }

  private async storeImage(
    lib: Catalog,
    entry: AgentAsset,
    bytes: Buffer,
    createdFile: (file: string) => void,
    command?: LibraryAddition,
    cache = new Map<string, { size: number; digest?: string }>()
  ) {
    const id = lib.id,
      assets = (lib.assets ??= []),
      group = entry.group || "default";

    const kind = await this.validateImage(bytes);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (command && command.preserveEntry !== true) {
      for (const a of assets) {
        if (!cache.has(a.path)) {
          const file = await libraryFile(this.root, id, a.path);
          const info = await optional(fs.lstat(file), null);
          cache.set(a.path, { size: info?.isFile() ? info.size : -1 });
        }
        const stored = cache.get(a.path)!;
        if (stored.size !== bytes.length) continue;
        if (!stored.digest) {
          const file = await libraryFile(this.root, id, a.path);
          stored.digest = createHash("sha256")
            .update(await fs.readFile(file))
            .digest("hex");
        }
        if (stored.digest === digest) return a;
      }
    }
    if (command) {
      ensureGroup(lib, group);
      if (command.renameOnConflict) {
        const used = new Set(
          assets
            .filter((a) => effectiveAssetGroup(a, lib) === group)
            .map((a) => a.id)
        );
        const stem = entry.id.replace(imagePattern, "");
        const ext = entry.id.slice(stem.length);
        for (let i = 2; used.has(entry.id); i++)
          entry.id = `${stem} (${i})${ext}`;
      }
      entry.entryId ??= randomUUID();
      assets.push(entry);
    }
    checkNames(lib);
    const filename = randomUUID() + "." + kind.ext;
    const path = await libraryFile(this.root, id, filename);
    await fs.mkdir(applicationPath(this.root, imageLibraryDirectory(id)), {
      recursive: true,
    });
    await fs.writeFile(path, bytes, { flag: "wx" });
    createdFile(path);
    Object.assign(entry, {
      filename,
      path: filename,
      sha256: digest,
      mimeType: kind.mime,
      size: bytes.length,
      collectedAt: Date.now(),
    });
    cache.set(filename, { size: bytes.length, digest });
  }

  async edit(
    id: string,
    command: LibraryEdit | LibraryAddition,
    actor: string,
    bytes?: Buffer,
    deleted = false,
    autoGroup = false,
    expectedRevision?: number
  ): Promise<{
    status: string;
    entry?: AgentAsset;
    ref?: string;
    group?: string;
    name?: string;
    moved?: number;
    count?: number;
    trash?: ReturnType<typeof batchReceipt>;
  }> {
    return this.withLibrary(
      id,
      async (lib, createdFile) => {
        if (
          expectedRevision !== undefined &&
          expectedRevision !== lib.repositoryRevision
        )
          fail("图库已变化，请重新查询后操作");
        const assets = (lib.assets ??= []),
          groups = (lib.assetGroups ??= []);
        const group = command.group || "default";
        const found = groups.find((g) => g.id === group);
        let entry: AgentAsset | undefined;
        if (command.action === "createGroup") {
          const key = required(command.group || command.name);
          if (groups.some((g) => g.id === key))
            return { status: "existing", group: key };
          ensureGroup(lib, key);
          const created = groups.find((g) => g.id === key);
          if (created)
            Object.assign(created, {
              displayName: command.name?.trim() || key,
              icon: command.icon,
              description: command.description,
            });
          return { status: "created", group: key };
        }
        if (
          command.action === "deleteGroup" ||
          command.action === "updateGroup"
        ) {
          if (!found) fail("分组已删除");
          if (command.action === "deleteGroup") {
            lib.assetGroups = groups.filter((g) => g !== found);
            let moved = 0;
            for (const a of assets)
              if (a.group === group) {
                a.group = "default";
                moved++;
              }
            return { status: "deleted", group, moved };
          } else {
            if (command.name !== undefined)
              found.displayName = required(command.name);
            if (command.description !== undefined)
              found.description = command.description;
            if (command.icon !== undefined)
              found.icon = command.icon || undefined;
            return { status: "updated", group, name: found.displayName };
          }
        } else {
          if (
            group !== "default" &&
            !found &&
            !(autoGroup && command.action === "add")
          )
            fail("分组已移除，请重新选择");
          const selected = new Set(
            command.action === "add" ? [] : command.entryIds
          );
          const targets = assets.filter((a) => selected.has(a.entryId!));
          if (
            command.action !== "add" &&
            (!selected.size || targets.length !== selected.size)
          )
            fail("素材已变化，请重新选择");
          if (command.action === "delete") {
            if (!deleted && id !== PUBLIC_LIBRARY) {
              const p = await this.profiles.get(id.slice(8));
              if (
                targets.some((a) =>
                  p?.portraitEntryId
                    ? p.portraitEntryId === a.entryId
                    : p?.portraitAsset === (a.legacyFilename ?? a.filename)
                )
              )
                fail("请先更换或清除默认立绘并保存");
              if (
                Object.values(p?.avatarSources ?? {}).some(
                  (source) =>
                    source.library === id && selected.has(source.entryId)
                )
              )
                fail("请先更换关联头像或清理对应的头像历史并保存");
            }
            lib.assets = assets.filter((a) => !targets.includes(a));
            return { status: "deleted", count: targets.length };
          } else if (command.action === "move") {
            for (const a of targets) a.group = group;
          } else {
            if (command.action === "add") {
              if (!bytes) fail("请选择图片");
              entry = {
                id: required(command.name),
                entryId: randomUUID(),
                type: "image",
                group,
                path: "",
                filename: "",
              };
            } else {
              if (command.action !== "update" || targets.length !== 1)
                fail("请选择单张图片");
              entry = targets[0];
              if (command.name !== undefined) entry.id = required(command.name);
              if (command.group !== undefined) entry.group = group;
            }
            if (command.description !== undefined)
              entry.description = command.description;
            if (bytes) {
              const existing = await this.storeImage(
                lib,
                entry,
                bytes,
                createdFile,
                command.action === "add" ? command : undefined
              );
              if (existing)
                return {
                  status: "existing",
                  entry: existing,
                  ref: buildLibraryAssetRef(existing, lib, lib.shortId),
                };
            }
          }
        }
        return {
          status: command.action === "add" ? "created" : "updated",
          ...(entry
            ? { entry, ref: buildLibraryAssetRef(entry, lib, lib.shortId) }
            : {}),
        };
      },
      actor,
      deleted
    );
  }
  async batches(id?: string) {
    const pictures = await this.transaction(async (index) =>
      Object.values(index)
        .filter((l) => !id || l.id === id)
        .flatMap((l) => l.trash ?? [])
    );
    return [...pictures, ...(await this.agents.trashBatches(id))].sort(
      (a, b) => b.time - a.time
    );
  }
  async process(
    batch: TrashBatch,
    selection: RestoreSelection,
    operationId: string,
    purge = false
  ) {
    const trash = purge ? this.trashItem : undefined;
    if (purge && !trash) fail("系统回收站暂不可用");
    if (!isImageLibrary(batch.library))
      return this.agents.processBatch(
        batch.library,
        batch.id,
        selection,
        operationId,
        trash
      );
    return this.transaction(async (index, save) => {
      const lib = index[batch.library],
        stored = lib?.trash?.find((b) => b.id === batch.id);
      if (!stored) fail("这批素材已处理，请刷新");
      if (
        !purge &&
        lib.id !== PUBLIC_LIBRARY &&
        !(await this.profiles.get(lib.id.slice(8)))
      )
        fail("原库已移除，请另存素材");
      const before = structuredClone(lib);
      const result = await recoverBatch(
        this.root,
        lib,
        stored,
        selection,
        trash,
        lib.trash
      );
      if (result.count) {
        lib.trash = lib.trash!.filter((b) => b.items.length);
        lib.repositoryRevision = (lib.repositoryRevision ?? 0) + 1;
        const replaced = await captureTrash(this.root, before, lib, "我");
        if (replaced) lib.trash.push(replaced);
        await save();
      }
      return result;
    });
  }
  start() {
    if (!this.trashItem) return;
    const clean = () => {
      if (!this.cleaning)
        this.cleaning = (async () => {
          for (const b of await this.batches())
            if (b.expires <= Date.now()) {
              await this.process(b, {}, randomUUID(), true).catch((error) =>
                logger.warn("过期素材清理待重试", { error })
              );
            }
        })()
          .catch((error) => logger.warn("读取回收记录失败", { error }))
          .finally(() => {
            this.cleaning = undefined;
          });
    };
    this.timer = setInterval(clean, 6 * 3600000);
    this.timer.unref?.();
    clean();
  }
  async close() {
    clearInterval(this.timer);
    await this.cleaning;
    this.lifetime.abort();
  }
  methods(files: AgentPrivateAssets): ToolMethod[] {
    const methods: ToolMethod[] = [];
    const add = (
      name: string,
      displayName: string,
      query: boolean,
      run: (args: ToolArguments, context: ToolCallContext) => Promise<unknown>
    ) => {
      methods.push({
        ...(query ? { kind: "query" as const } : {}),
        metadata: {
          name,
          displayName,
          agentCallable: false,
          parameters: [],
          returnType: "object",
        },
        summarizeRequest: () => null,
        completionBound: true,
        ...(name === "edit_library"
          ? {
              reserveRequest: async (
                args: Readonly<ToolArguments>,
                task: string
              ) =>
                args.source ? files.reserveSource(args.source, task) : () => {},
            }
          : {}),
        invoke: async (a, c) => (await run(a, c)) as JsonValue,
      });
    };
    add("image_library", "读取素材库", true, async (a) => {
      const lib = await this.get(required(a.id));
      if (!lib) return null;
      const {
        id,
        shortId,
        name,
        displayName,
        assets,
        assetGroups,
        repositoryRevision,
      } = lib;
      return {
        id,
        name,
        ...(shortId ? { shortId } : {}),
        ...(displayName ? { displayName } : {}),
        assets: assets ?? [],
        assetGroups: assetGroups ?? [],
        ...(repositoryRevision !== undefined ? { repositoryRevision } : {}),
      };
    });
    add("library_list", "列出素材库", true, async () =>
      (await this.identities()).map(({ id, name, displayName, shortId }) => ({
        id,
        name,
        ...(displayName ? { displayName } : {}),
        ...(shortId ? { shortId } : {}),
      }))
    );
    add("library_trash", "最近删除", true, async (a) =>
      this.batches(a.id ? required(a.id) : undefined)
    );
    add("edit_library", "编辑图库", false, async (a, c) => {
      const bytes = a.source ? await files.readSource(a.source, c) : undefined;
      return this.edit(
        required(a.id),
        a.change as unknown as LibraryEdit | LibraryAddition,
        "我",
        bytes,
        a.deleted === true,
        true
      );
    });
    add("recover_library", "处理回收记录", false, async (a, c) => {
      const batch = (await this.batches(required(a.id))).find(
        (b) => b.id === a.batch_id
      );
      if (!batch) fail("这批素材已处理，请刷新");
      return this.process(
        batch,
        (a.selection as RestoreSelection) ?? {},
        c.taskId,
        a.purge === true
      );
    });
    return methods;
  }
}
