// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  applicationPath,
  containedApplicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { DEFAULT_QUICK_ACTION_SETS } from "../../shared/quick-actions/defaults";
import type { QuickActionSet } from "../../shared/quick-actions/types";
import type {
  QuickActionMutation,
  QuickActionReceipt,
  QuickActionSnapshot,
} from "../../shared/runtime/quick-actions";
import type { JsonValue } from "../../shared/runtime/tools";
import { stableJson } from "../../shared/runtime/json";
import { isEntityId } from "../../shared/runtime/entity-id";
import { assertJson, ToolRuntimeError } from "../tools/types";
import {
  JsonDocumentFile,
  dataObject as object,
  dataRevision,
} from "../storage/json-document";
export const QUICK_ACTION_FILE = "llm-chat/quick-actions-index.json";
const MAX_BYTES = 32 * 1024 ** 2;
const hash = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
function fail(code: string, message: string): never {
  throw new ToolRuntimeError("QUICK_ACTION_" + code, message);
}
function identity(value: unknown): asserts value is string {
  if (!isEntityId(value)) fail("INVALID", "快捷操作标识无效");
}
function setRevision(set: QuickActionSet) {
  const { updatedAt: _updated, repositoryRevision: _revision, ...value } = set;
  return hash(stableJson(value as unknown as JsonValue));
}
function document(value: unknown): QuickActionSet {
  assertJson(value);
  if (
    !object(value) ||
    !isEntityId(value.id) ||
    typeof value.name !== "string" ||
    !value.name.trim() ||
    typeof value.isEnabled !== "boolean" ||
    typeof value.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(value.updatedAt)) ||
    !Array.isArray(value.actions) ||
    value.actions.length > 10000
  )
    fail("INVALID", "快捷操作组格式无效，请检查名称、更新时间和操作列表");
  if (value.description !== undefined && typeof value.description !== "string")
    fail("INVALID", "快捷操作组描述需要文本");
  const ids = new Set<string>();
  for (const action of value.actions) {
    if (
      !object(action) ||
      !isEntityId(action.id) ||
      ids.has(action.id) ||
      typeof action.label !== "string" ||
      typeof action.content !== "string" ||
      typeof action.autoSend !== "boolean"
    )
      fail("INVALID", "快捷操作内容无效，操作标识需保持唯一");
    ids.add(action.id);
    if (action.isEnabled !== undefined && typeof action.isEnabled !== "boolean")
      fail("INVALID", "快捷操作启用状态无效");
    for (const key of ["description", "hotkey"])
      if (action[key] !== undefined && typeof action[key] !== "string")
        fail("INVALID", "快捷操作文本字段无效");
    if (action.lineProcessing !== undefined) {
      const line = action.lineProcessing;
      if (!object(line) || typeof line.enabled !== "boolean")
        fail("INVALID", "逐行处理配置无效");
      for (const key of [
        "prefix",
        "suffix",
        "regexPattern",
        "regexReplace",
        "regexFlags",
      ])
        if (line[key] !== undefined && typeof line[key] !== "string")
          fail("INVALID", "逐行处理文本字段无效");
    }
  }
  const result = structuredClone(value) as unknown as QuickActionSet;
  delete result.repositoryRevision;
  return result;
}
interface MigrationInput {
  relative: string;
  raw: Buffer;
}
export class QuickActionRepository {
  private file: JsonDocumentFile;
  private archived = false;
  constructor(
    private root: string,
    private changed?: () => void
  ) {
    this.file = this.documentFile(QUICK_ACTION_FILE);
  }
  private documentFile(file: string) {
    return new JsonDocumentFile({
      root: this.root,
      file,
      code: "QUICK_ACTION",
      label: "快捷操作",
      limit: MAX_BYTES,
    });
  }
  private async optional(relative: string) {
    const file = this.documentFile(relative);
    try {
      return await file.read();
    } finally {
      await file.shutdown();
    }
  }
  private parse(raw: Uint8Array): Record<string, unknown> {
    try {
      const value: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true })
          .decode(raw)
          .replace(/^\uFEFF/, "")
      );
      if (object(value)) return value;
    } catch {}
    return fail(
      "INVALID",
      "快捷操作文件格式损坏，原文件已保留，请修复后重新加载"
    );
  }
  private validate(sets: unknown): QuickActionSet[] {
    if (!Array.isArray(sets) || sets.length > 4096)
      fail("INVALID", "快捷操作组列表无效，请检查原文件");
    const result = sets.map(document);
    if (new Set(result.map((set) => set.id)).size !== result.length)
      fail("INVALID", "快捷操作组标识重复");
    return result;
  }
  private snapshot(sets: QuickActionSet[]): QuickActionSnapshot {
    const revisions = sets.map(setRevision);
    return {
      revision: hash(JSON.stringify(revisions)),
      sets: sets.map((set, index) => ({
        ...set,
        repositoryRevision: revisions[index],
      })),
    };
  }
  private async load(
    value: Record<string, unknown>,
    raw?: Buffer | null
  ): Promise<{ sets: QuickActionSet[]; inputs: MigrationInput[] }> {
    if (value.sets !== undefined)
      return { sets: this.validate(value.sets), inputs: [] };
    if (value.repository !== undefined) {
      if (
        !object(value.repository) ||
        value.repository.schema !== 1 ||
        !Array.isArray(value.repository.records)
      )
        fail("INVALID", "快捷操作保存记录无效");
      return {
        sets: this.validate(
          value.repository.records.map((record) => {
            if (!object(record)) fail("INVALID", "快捷操作组格式无效");
            return record.document;
          })
        ),
        inputs: [],
      };
    }
    if (Object.keys(value).length && !Array.isArray(value.quickActionSets))
      fail("INVALID", "快捷操作索引格式无效，原文件已保留");
    const inputs: MigrationInput[] = raw
      ? [{ relative: QUICK_ACTION_FILE, raw }]
      : [];
    const ids = new Set<string>();
    for (const meta of (value.quickActionSets ?? []) as unknown[]) {
      if (!object(meta)) fail("INVALID", "快捷操作索引条目无效");
      identity(meta.id);
      if (ids.has(meta.id)) fail("INVALID", "快捷操作索引标识重复");
      ids.add(meta.id);
    }
    const directory = "llm-chat/quick-actions";
    const entries = await fs
      .readdir(applicationPath(this.root, directory), { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.name.endsWith(".json")) continue;
      const id = entry.name.slice(0, -5);
      identity(id);
      ids.add(id);
    }
    const sets: QuickActionSet[] = [];
    for (const id of ids) {
      const relative = directory + "/" + id + ".json";
      await containedApplicationPath(
        applicationPath(this.root, directory),
        id + ".json"
      );
      const input = await this.optional(relative);
      if (!input.raw)
        fail(
          "LEGACY_MISSING",
          "快捷操作组文件缺失，请修复索引或恢复备份：" + id
        );
      const set = document(input.value);
      if (set.id !== id) fail("INVALID", "快捷操作文件与组标识不一致：" + id);
      sets.push(set);
      inputs.push({ relative, raw: input.raw });
    }
    if (!Object.keys(value).length && !ids.size)
      sets.push(...DEFAULT_QUICK_ACTION_SETS.map(document));
    return { sets: this.validate(sets), inputs };
  }
  read() {
    return this.file.transact(async (value, raw) => ({
      result: this.snapshot((await this.load(value, raw)).sets),
    }));
  }
  async mutate(input: QuickActionMutation): Promise<QuickActionReceipt> {
    if (this.archived)
      throw new ToolRuntimeError(
        "REPOSITORY_RESTORING",
        "配置归档正在处理，请稍后保存快捷操作"
      );
    assertJson(input);
    if (
      !object(input) ||
      Object.keys(input).some(
        (k) => !["operationId", "upserts", "deletes"].includes(k)
      ) ||
      !isEntityId(input.operationId) ||
      !Array.isArray(input.upserts) ||
      !Array.isArray(input.deletes) ||
      (!input.upserts.length && !input.deletes.length) ||
      input.upserts.length + input.deletes.length > 4096
    )
      fail("INVALID", "快捷操作保存参数无效");
    const command = structuredClone(input),
      ids = new Set<string>();
    for (const item of command.upserts) {
      if (
        !object(item) ||
        (item.expectedRevision !== null && !dataRevision(item.expectedRevision))
      )
        fail("INVALID", "请先加载快捷操作组后保存");
      item.set = document(item.set);
      if (ids.has(item.set.id)) fail("INVALID", "同一操作重复修改了快捷操作组");
      ids.add(item.set.id);
    }
    for (const item of command.deletes) {
      if (
        !object(item) ||
        !isEntityId(item.id) ||
        !dataRevision(item.expectedRevision) ||
        ids.has(item.id)
      )
        fail("INVALID", "请重新选择要删除的快捷操作组");
      ids.add(item.id);
    }
    const fingerprint = hash(
      stableJson({
        upserts: command.upserts,
        deletes: command.deletes,
      } as unknown as JsonValue)
    );
    return this.file.transact(
      async (value, raw) => {
        const { sets, inputs } = await this.load(value, raw);
        const find = (id: string) => sets.find((set) => set.id === id);
        for (const item of command.upserts) {
          const current = find(item.set.id);
          if ((current ? setRevision(current) : null) !== item.expectedRevision)
            fail(
              "CONFLICT",
              "快捷操作组已更新，当前草稿已保留，请重新加载后合并"
            );
        }
        for (const item of command.deletes) {
          const current = find(item.id);
          if (!current || setRevision(current) !== item.expectedRevision)
            fail("CONFLICT", "待删除的快捷操作组已更新，请重新选择后删除");
        }
        for (const item of command.upserts) {
          const index = sets.findIndex((set) => set.id === item.set.id);
          if (index < 0) sets.push(item.set);
          else sets[index] = item.set;
        }
        const deleted = new Set(command.deletes.map((item) => item.id));
        const nextSets = this.validate(
          sets.filter((set) => !deleted.has(set.id))
        );
        for (const item of inputs)
          await writeAtomic(
            applicationPath(
              this.root,
              "llm-chat/backups/quick-actions/" + hash(item.raw) + ".json"
            ),
            item.raw,
            0o600
          );
        for (const item of inputs) {
          if (item.relative === QUICK_ACTION_FILE) continue;
          const latest = await this.optional(item.relative);
          if (!latest.raw?.equals(item.raw))
            fail("CONFLICT", "历史快捷操作文件已有外部更新，请重新加载");
        }
        const snapshot = this.snapshot(nextSets);
        const {
          repository: _repository,
          quickActionSets: _legacyIndex,
          ...other
        } = value;
        return {
          result: {
            revision: snapshot.revision,
            sets: [
              ...command.upserts.map((item) => ({
                id: item.set.id,
                revision: setRevision(item.set),
              })),
              ...command.deletes.map((item) => ({
                id: item.id,
                revision: null,
              })),
            ],
          },
          next: { ...other, version: "3.0.0", sets: nextSets },
        };
      },
      {
        operation: { id: command.operationId, fingerprint },
        committed: this.changed,
      }
    );
  }
  async mergeArchive(
    source: Uint8Array,
    files: readonly { relative: string; content: Uint8Array }[]
  ) {
    const value = this.parse(source);
    let incoming: QuickActionSet[];
    if (value.sets !== undefined) incoming = this.validate(value.sets);
    else if (value.repository !== undefined) {
      if (
        !object(value.repository) ||
        value.repository.schema !== 1 ||
        !Array.isArray(value.repository.records)
      )
        fail("INVALID", "导入的快捷操作记录无效");
      incoming = this.validate(
        value.repository.records.map((record) => {
          if (!object(record)) fail("INVALID", "导入的快捷操作组无效");
          return record.document;
        })
      );
    } else {
      if (!Array.isArray(value.quickActionSets))
        fail("INVALID", "导入的快捷操作索引格式无效");
      const ids = new Set<string>();
      for (const meta of value.quickActionSets) {
        if (!object(meta)) fail("INVALID", "导入的快捷操作索引条目无效");
        identity(meta.id);
        if (ids.has(meta.id)) fail("INVALID", "导入的快捷操作组重复");
        ids.add(meta.id);
      }
      const prefix = "llm-chat/quick-actions/";
      for (const file of files)
        if (
          file.relative.startsWith(prefix) &&
          file.relative.endsWith(".json")
        ) {
          const id = file.relative.slice(prefix.length, -5);
          identity(id);
          ids.add(id);
        }
      incoming = this.validate(
        [...ids].map((id) => {
          const raw = files.find(
            (file) => file.relative === prefix + id + ".json"
          )?.content;
          if (!raw) fail("LEGACY_MISSING", "导入包缺少快捷操作组文件：" + id);
          const set = document(this.parse(raw));
          if (set.id !== id) fail("INVALID", "导入快捷操作文件与标识不一致");
          return set;
        })
      );
    }
    let current: QuickActionSet[] = [];
    await this.file.validateArchive(undefined, async (value) => {
      current = (await this.load(value)).sets;
    });
    const sets = new Map(current.map((set) => [set.id, set]));
    for (const set of incoming) sets.set(set.id, set);
    return { version: "3.0.0", sets: this.validate([...sets.values()]) };
  }
  async archiveScope<T>(action: () => Promise<T>, restoring: boolean) {
    if (this.archived)
      throw new ToolRuntimeError("REPOSITORY_RESTORING", "配置归档正在处理");
    this.archived = true;
    try {
      return await this.file.archiveScope(action, restoring, this.changed);
    } finally {
      this.archived = false;
    }
  }
  async validateArchive(paths?: readonly string[]) {
    if (
      paths &&
      !paths.some(
        (p) =>
          p.toLowerCase() === QUICK_ACTION_FILE ||
          p.toLowerCase().startsWith("llm-chat/quick-actions/")
      )
    )
      return;
    await this.file.validateArchive(undefined, (value) => this.load(value));
  }
  close() {
    return this.file.shutdown();
  }
}
