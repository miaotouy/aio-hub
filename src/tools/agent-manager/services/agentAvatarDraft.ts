// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { deleteToTrash, joinPath } from "@/platform";
import {
  lstat,
  mkdir,
  readFile,
  stat,
  writeFile,
  type FileInfo,
} from "@/platform/native/fs";
import { getAppConfigDir } from "@/utils/appPath";
import { backendAgentsClient } from "@/services/backend-agents-client";
import { isAgentId } from "@/shared/agents/identity";
import { agentResourceReferences } from "@/shared/agents/resource-references";
import type { AgentEditData } from "@/shared/agents/types";
import { AGENT_ASSET_MAX_BYTES } from "@/shared/runtime/agent-assets";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { inferMimeTypeFromExtension } from "@/utils/fileTypeMetadata";
import { createModuleLogger } from "@/utils/logger";
import {
  getAgentStorageSubdirectory,
  resolveAgentAvatarPath,
} from "../utils/agentAssetUtils";
import { getAgentPrivateAssetPath } from "./agentPrivateAssetClient";

const imageExtension = /^(png|jpe?g|gif|webp|svg|ico|avif|bmp)$/i;
const logger = createModuleLogger("agent-manager/avatar-draft");
const errorHandler = createModuleErrorHandler("agent-manager/avatar-draft");
const version = ({ size, mtime, birthtime, dev, ino }: FileInfo) =>
  JSON.stringify([size, mtime, birthtime, dev, ino]);

interface PendingAvatar {
  key: string;
  name: string;
  kind: "add" | "remove";
  revert(): void;
}

interface StagedAvatar {
  name: string;
  url: string;
  blob: Blob;
  previousIcon?: string;
  previousInHistory: boolean;
  source?: { path: string; version: string };
  publication?: Promise<string>;
}

function referenceKey(root: string, id: string, value: string) {
  const raw = value.trim().replace(/^"(.*)"$/, "$1");
  const resolved = resolveAgentAvatarPath({ id, icon: raw }) ?? raw;
  const local = resolved.replace(/\\/g, "/");
  let path = local;
  if (/^appdata:\/\//i.test(local)) {
    const relative = local.slice(10).split(/[?#]/, 1)[0];
    path = `${root}/${relative.replace(/^llm-chat\/agents\//i, "agent-manager/agents/")}`;
  } else if (/^file:\/\//i.test(local)) {
    path = local
      .slice(7)
      .split(/[?#]/, 1)[0]
      .replace(/^\/(?=[a-z]:)/i, "");
  } else if (!/^(?:\/|[a-z][\w+.-]*:)/i.test(local)) {
    path = `${root}/${getAgentStorageSubdirectory(id)}/${local}`;
  }
  // Compare ordinary paths as well as file/appdata URLs and their escaped spellings.
  try {
    path = decodeURIComponent(path);
  } catch {
    /* Literal percent in a file name. */
  }
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, "/").toLowerCase().split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

export function createAgentAvatarDraft(
  agentId: string,
  initial?: AgentEditData
) {
  if (!isAgentId(agentId)) throw Error("角色标识无效");
  const directory = getAgentStorageSubdirectory(agentId);
  const prefix = `appdata://${directory}/`;
  const staged = new Map<string, StagedAvatar>();
  const removed = new Map<string, { selection?: string; version?: string }>();
  const published = new Map<string, string>();
  let baseline = initial && [...(initial.avatarHistory ?? [])];
  let initialIcon = initial?.icon;
  let disposed = false;

  function assertOpen() {
    if (disposed) throw Error("角色头像草稿已关闭");
  }

  const avatarKey = (value?: string) =>
    resolveAgentAvatarPath({ id: agentId, icon: value }) ?? "";

  function captureInitial(data: AgentEditData) {
    if (baseline) return baseline;
    initialIcon = data.icon;
    return (baseline = [...(data.avatarHistory ?? [])]);
  }

  function ownedName(value: string): string | undefined {
    const key = avatarKey(value);
    if (!key.startsWith(prefix)) return;
    const name = key.slice(prefix.length);
    if (
      isAgentId(name) &&
      imageExtension.test(name.split(".").at(-1) ?? "") &&
      name.includes(".")
    )
      return name;
  }

  function preview(value: string) {
    return staged.get(ownedName(value) ?? "")?.url;
  }

  async function stage(
    input: string | Blob,
    extension: string,
    data: AgentEditData
  ) {
    assertOpen();
    captureInitial(data);
    const ext = extension.toLowerCase();
    if (!imageExtension.test(ext)) throw Error("请选择支持的头像图片格式");
    const filename = `avatar-${Date.now()}-${crypto.randomUUID()}.${ext}`;
    let source: StagedAvatar["source"];
    let blob: Blob;
    const checkSize = (size: number) => {
      if (!size || size > AGENT_ASSET_MAX_BYTES)
        throw Error("请选择有内容且在 256 MiB 以内的图片");
    };
    if (typeof input === "string") {
      const before = await stat(input);
      if (!before.isFile) throw Error("请选择头像图片文件");
      checkSize(before.size);
      const bytes = await readFile(input);
      checkSize(bytes.byteLength);
      source = { path: input, version: version(before) };
      if (
        bytes.byteLength !== before.size ||
        version(await stat(input)) !== source.version
      )
        throw Error("头像来源已变化，请重新选择图片");
      blob = new Blob([bytes], { type: inferMimeTypeFromExtension(filename) });
    } else {
      checkSize(input.size);
      blob = input;
    }
    assertOpen();
    staged.set(filename, {
      name: source ? source.path.split(/[\\/]/).at(-1)! : filename,
      url: URL.createObjectURL(blob),
      blob,
      source,
      previousIcon: data.icon,
      previousInHistory: !!data.avatarHistory?.some(
        (value) => avatarKey(value) === avatarKey(data.icon)
      ),
    });
    return filename;
  }

  async function markRemoval(value: string, data: AgentEditData) {
    assertOpen();
    const originals = captureInitial(data);
    const key = avatarKey(value);
    const selection = avatarKey(data.icon) === key ? data.icon : undefined;
    const name = ownedName(value);
    const existing = removed.get(key);
    let stamp = existing?.version;
    if (
      !existing &&
      name &&
      originals.some((entry) => avatarKey(entry) === key)
    ) {
      try {
        stamp = await privateVersion(name);
      } catch (error) {
        logger.debug("无法确认旧头像文件状态，保留文件", { name, error });
      }
    }
    assertOpen();
    removed.set(key, { selection, version: stamp });
  }

  async function privateVersion(name: string) {
    const path = await getAgentPrivateAssetPath(agentId, name);
    const parent = await lstat(
      await joinPath(await getAppConfigDir(), directory)
    );
    const info = await lstat(path);
    if (
      parent.isDirectory &&
      !parent.isSymlink &&
      info.isFile &&
      !info.isSymlink &&
      !(info.nlink && info.nlink > 1)
    )
      return version(info);
  }

  function pending(data: AgentEditData): PendingAvatar[] {
    if (disposed) return [];
    const history = data.avatarHistory ?? [];
    const originals = captureInitial(data);
    const keys = new Set(history.map(avatarKey));
    const selection = avatarKey(data.icon);
    const items: PendingAvatar[] = [];
    for (const [name, item] of staged) {
      const key = avatarKey(name);
      if (!keys.has(key) && selection !== key) continue;
      items.push({
        key: `avatar:add:${name}`,
        name: item.name,
        kind: "add",
        revert() {
          if (disposed) return;
          const current = data.avatarHistory ?? [];
          data.avatarHistory = current.filter(
            (value) => avatarKey(value) !== key
          );
          if (avatarKey(data.icon) !== key) return;
          const previous = item.previousIcon;
          data.icon =
            item.previousInHistory &&
            !current.some((value) => avatarKey(value) === avatarKey(previous))
              ? ""
              : previous;
        },
      });
    }
    for (const value of originals) {
      const key = avatarKey(value);
      if (keys.has(key)) continue;
      keys.add(key);
      items.push({
        key: `avatar:remove:${key}`,
        name: value.startsWith("data:")
          ? "内嵌头像"
          : value.split(/[\\/]/).at(-1) || value,
        kind: "remove",
        revert() {
          if (disposed) return;
          const current = [...(data.avatarHistory ?? [])];
          if (current.some((entry) => avatarKey(entry) === key)) return;
          originals.forEach((entry, index) => {
            if (avatarKey(entry) !== key) return;
            const next = current.findIndex(
              (value) => originals.indexOf(value) > index
            );
            current.splice(next < 0 ? current.length : next, 0, entry);
          });
          data.avatarHistory = current;
          const record = removed.get(key);
          const originalSelection = record
            ? record.selection
            : avatarKey(initialIcon) === key
              ? initialIcon
              : undefined;
          if (!data.icon && originalSelection) data.icon = originalSelection;
        },
      });
    }
    return items;
  }

  async function prepare(data: AgentEditData): Promise<void> {
    assertOpen();
    if (!staged.size) return;
    const referenced = new Set(
      agentResourceReferences(data).map(({ value }) => avatarKey(value))
    );
    for (const [name, item] of staged) {
      if (!referenced.has(avatarKey(name))) continue;
      if (item.publication) {
        const stamp = await item.publication;
        if ((await privateVersion(name).catch(() => undefined)) !== stamp)
          throw Error(`头像「${item.name}」的保存文件已变化，请重新选择图片`);
        continue;
      }
      item.publication = publish(name, item).catch((error) => {
        item.publication = undefined;
        throw error;
      });
      await item.publication;
    }
  }

  async function publish(name: string, item: StagedAvatar): Promise<string> {
    const source = item.source;
    if (
      source &&
      (await stat(source.path)
        .then(version)
        .catch(() => undefined)) !== source.version
    )
      throw Error(`头像来源「${item.name}」已移走或变化，请重新选择图片`);
    const target = await joinPath(await getAppConfigDir(), directory);
    const path = await joinPath(target, name);
    const bytes = new Uint8Array(await item.blob.arrayBuffer());
    assertOpen();
    await mkdir(target, { recursive: true });
    assertOpen();
    await writeFile(path, bytes, { createNew: true });
    const stamp = version(await lstat(path));
    published.set(name, stamp);
    return stamp;
  }

  async function finish(saved: AgentEditData): Promise<void> {
    if (disposed) return;
    const candidates = new Map(published);
    for (const [key, record] of removed) {
      const name = ownedName(key);
      if (name && record.version) candidates.set(name, record.version);
    }
    if (!candidates.size) return;
    try {
      const root = await getAppConfigDir();
      const keyFor = (value: string, id = agentId) =>
        referenceKey(root, id, value);
      const referenced = new Set(
        agentResourceReferences(saved).map(({ value }) => keyFor(value))
      );
      const unused = [...candidates].filter(
        ([name]) => !referenced.has(keyFor(name))
      );
      if (!unused.length) return;
      const { agents, issues } = await backendAgentsClient.list();
      if (issues.length || !agents.some((agent) => agent.id === agentId))
        return;
      for (const agent of agents)
        for (const { value } of agentResourceReferences(agent))
          referenced.add(keyFor(value, agent.id));

      for (const [name, stamp] of unused) {
        if (disposed || referenced.has(keyFor(name))) continue;
        const current = await privateVersion(name).catch(() => undefined);
        if (disposed || current !== stamp) continue;
        try {
          await deleteToTrash(await joinPath(root, directory, name));
        } catch (error) {
          errorHandler.warn(
            error,
            `头像「${name}」未能移入回收站，可在角色目录中重试`
          );
        }
      }
    } catch (error) {
      logger.warn("无法确认头像引用，保留文件", error);
    }
  }

  function dispose(): void {
    disposed = true;
    for (const item of staged.values()) URL.revokeObjectURL(item.url);
    staged.clear();
    removed.clear();
    published.clear();
  }

  return {
    agentId,
    stage,
    preview,
    markRemoval,
    pending,
    prepare,
    finish,
    dispose,
  };
}

export type AgentAvatarDraft = ReturnType<typeof createAgentAvatarDraft>;
