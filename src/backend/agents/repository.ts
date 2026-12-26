// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  captureTrash,
  groupIdentities,
  recoverBatch,
  trashPaths,
} from "./asset-trash";
import {
  batchReceipt,
  type TrashBatch,
  type RestoreSelection,
} from "../../shared/agents/library";
import { validateAgentModuleConfig } from "../../shared/agents/module-contributions";
import {
  mergeAgentConfig,
  changedAgentFields,
} from "../../shared/agents/config-merge";
import { stableJson } from "../../shared/runtime/json";
import type { JsonValue } from "../../shared/runtime/tools";
import { ensureAgentAssetEntryIds } from "../../shared/agents/asset-refs";
import { isAgentId } from "../../shared/agents/identity";
import { createModuleLogger } from "../logging";
import fs from "node:fs/promises";
import { watch, type FSWatcher } from "node:fs";
import { acceptsFileEdit, permissionChanges } from "./file-edits";
import path from "node:path";
import { randomInt } from "node:crypto";
import { isAgentShortId } from "../../shared/agents/exchange-format";
import {
  encodeProjection,
  hash,
  importedProjection,
  inspectJsonProjection,
  materializeJsonProjection,
  parseProjection,
  pendingProjection,
  type JsonProjection,
} from "../storage/json-projection";
import { boundedOperationReceipts } from "../storage/operation-receipts";
import {
  applicationPath,
  relativeApplicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import {
  AgentExchangeError,
  migrateAgentSchema,
} from "../../shared/agents/agent-schema";
import { migrateSkillAgentConfig } from "../../shared/skills/agent-access";
import { migrateDistilleryAgentConfig } from "../../shared/web-distillery/agent-migration";
import { migrateAgent } from "../../shared/agents/migration";
import { pruneRetiredAgentBindings } from "../../shared/runtime/retired-agent-tools";
import {
  AgentCategory,
  AgentCategoryLabels,
  type ChatAgent,
} from "../../shared/agents/types";
import { stripDefaultContextCompressionPromptsFromParameters } from "../../shared/chat/llm";
import type {
  AgentIdentityCommand,
  AgentPatchCommand,
  AgentRepositoryIssue,
  AgentRepositoryRpc,
  AgentRepositorySnapshot,
  AgentWriteCommand,
  AgentWriteReceipt,
} from "../../shared/runtime/agents";

export class AgentRepositoryError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "AgentRepositoryError";
  }
}
interface RecordFile {
  schema: 1;
  id: string;
  revision: number;
  document: ChatAgent | null;
  /** Keep a deleted role's namespace retired. */
  shortId?: string;
  /** Assigned forward references can outlive a partially completed import. */
  importShortIds?: string[];
  projection: JsonProjection;
  trash?: TrashBatch[];
  operations: Record<
    string,
    { fingerprint: string; receipt: AgentWriteReceipt }
  >;
}
const queues = new Map<string, Promise<unknown>>();
type AssetIdentity = Pick<ChatAgent, "id" | "shortId" | "name" | "displayName">;
interface ShortIdIndex {
  used: Set<string>;
  identities: Map<string, AssetIdentity>;
  reserved: Map<string, string>;
  reservedCodes: Set<string>;
}
const shortIdIndexes = new Map<string, ShortIdIndex>();
function allocateShortId(
  { used, reservedCodes }: ShortIdIndex,
  preferred?: string
) {
  let code = preferred ?? "";
  while (!code || used.has(code) || reservedCodes.has(code))
    code = randomInt(36 ** 8)
      .toString(36)
      .padStart(8, "0");
  return code;
}
const fail = (code: string, message: string): never => {
  throw new AgentRepositoryError(code, message);
};
function identity(value: unknown): asserts value is string {
  if (!isAgentId(value)) fail("INVALID_AGENT_ID", "智能体标识无效");
  try {
    relativeApplicationPath(value);
  } catch {
    fail("INVALID_AGENT_ID", "智能体标识无效");
  }
}
function revision(value: unknown, allowNull = false) {
  if (allowNull && value === null) return;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    fail("INVALID_AGENT_REVISION", "请重新加载智能体后保存");
}
function document(value: unknown, id: string): ChatAgent {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("INVALID_AGENT", "智能体配置格式无效");
  const agent = JSON.parse(JSON.stringify(value)) as ChatAgent;
  if (
    agent.assetLibraries !== undefined &&
    (!Array.isArray(agent.assetLibraries) ||
      agent.assetLibraries.some(
        (grant) =>
          !grant ||
          typeof grant !== "object" ||
          !isAgentId(grant.agentId) ||
          Object.keys(grant).some(
            (key) => key !== "agentId" && key !== "groupIds"
          ) ||
          (grant.groupIds !== undefined &&
            (!Array.isArray(grant.groupIds) ||
              grant.groupIds.some(
                (group) => typeof group !== "string" || !group.trim()
              )))
      ))
  )
    fail("INVALID_AGENT", "素材库授权格式无效，请重新选择角色和分组");
  delete (agent as ChatAgent & { assetNamespace?: unknown }).assetNamespace;
  delete (agent as ChatAgent & { assetDependencies?: unknown })
    .assetDependencies;
  const moduleError = validateAgentModuleConfig(agent.moduleConfig);
  if (moduleError) fail("INVALID_AGENT", moduleError);
  const inherited = agent.subAgentConfig?.modelBindingMode === "inherit_caller";
  for (const key of ["name", "createdAt"] as const)
    if (typeof agent[key] !== "string" || !agent[key].trim())
      fail("INVALID_AGENT", `智能体配置缺少 ${key}`);
  for (const key of ["profileId", "modelId"] as const)
    if (typeof agent[key] !== "string" || (!inherited && !agent[key].trim()))
      fail("INVALID_AGENT", `智能体配置缺少 ${key}`);
  if (
    agent.id !== id ||
    !agent.parameters ||
    typeof agent.parameters !== "object" ||
    Array.isArray(agent.parameters) ||
    !Array.isArray(agent.presetMessages) ||
    !Array.isArray(agent.greetings) ||
    !agent.toolCallConfig ||
    typeof agent.toolCallConfig !== "object" ||
    Array.isArray(agent.toolCallConfig) ||
    !agent.extensionConfig ||
    typeof agent.extensionConfig !== "object" ||
    Array.isArray(agent.extensionConfig)
  )
    fail("INVALID_AGENT", "智能体详情尚未完整加载，请保留草稿并重新加载");
  try {
    migrateAgentSchema(agent);
  } catch (error) {
    if (error instanceof AgentExchangeError)
      fail("UNSUPPORTED_AGENT_SCHEMA", error.message);
    fail("INVALID_AGENT", "智能体包含无效的预设消息内容，请修正后重试");
  }
  delete agent.repositoryRevision;
  agent.parameters = stripDefaultContextCompressionPromptsFromParameters(
    agent.parameters
  );
  const prefix = `appdata://agent-manager/agents/${id}/`;
  if (agent.icon?.trim().startsWith(prefix))
    agent.icon = agent.icon.trim().slice(prefix.length);
  return agent;
}
/** Per-entity atomic envelope is the acceptance boundary. agent.json is an external-editor projection. */
export class AgentRepository {
  private readonly logger = createModuleLogger("backend/agents");
  private initialized?: Promise<void>;
  private watcher?: FSWatcher;
  private readonly fileTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly trashOwners = new Set<string>();
  private readonly observed = new Map<string, number>();
  private issues: AgentRepositoryIssue[] = [];
  private readonly pendingMigrations = new Map<
    string,
    { name: string; changes: Set<string> }
  >();
  constructor(
    private readonly root: string,
    private readonly changed?: () => void
  ) {}
  private filename(id: string) {
    identity(id);
    return this.safe(`agent-manager/repository/${id}.json`);
  }
  private safe(relative: string) {
    return applicationPath(this.root, relative);
  }
  private async optional(relative: string) {
    try {
      return await fs.readFile(this.safe(relative), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  private get rootKey() {
    const root = path.resolve(this.root);
    return process.platform === "win32" ? root.toLowerCase() : root;
  }
  private get shortIds(): ShortIdIndex {
    const key = this.rootKey;
    let index = shortIdIndexes.get(key);
    if (!index) {
      index = {
        used: new Set(),
        identities: new Map(),
        reserved: new Map(),
        reservedCodes: new Set(),
      };
      shortIdIndexes.set(key, index);
    }
    return index;
  }
  /** Archive restore replaces repository files under the backend's exclusive maintenance scope. */
  invalidateAfterRestore() {
    this.initialized = undefined;
    this.pendingMigrations.clear();
    this.observed.clear();
  }
  async watchFiles(run: (action: () => Promise<void>) => Promise<void>) {
    if (this.watcher || !this.changed) return;
    try {
      const root = this.safe("agent-manager");
      await fs.mkdir(root, { recursive: true });
      this.watcher = watch(
        root,
        { recursive: true, persistent: false },
        (_, filename) => {
          const name = String(filename ?? "").replaceAll("\\", "/");
          const id =
            /^agents\/([^/]+)\/agent\.json$/.exec(name)?.[1] ??
            /^repository\/([^/]+)\.json$/.exec(name)?.[1];
          if (!isAgentId(id)) return;
          clearTimeout(this.fileTimers.get(id));
          this.fileTimers.set(
            id,
            setTimeout(() => {
              this.fileTimers.delete(id);
              void run(async () => {
                await this.initialize();
                await this.transaction(async () => {
                  const record = await this.readRecord(id);
                  if (!record) return;
                  if (record.revision !== this.observed.get(id)) {
                    this.indexShortIds(record);
                    this.changed?.();
                  } else if (record.document) {
                    await this.syncFile(record).catch(() => this.changed?.());
                  }
                });
              }).catch((error) =>
                this.logger.warn("读取智能体文件变化失败", { id, error })
              );
            }, 240)
          );
        }
      );
      this.watcher.on("error", (error) => {
        this.stopWatching();
        this.logger.warn("智能体文件监听已停止，可手动刷新", { error });
      });
    } catch (error) {
      this.logger.warn("智能体文件监听启动失败，可手动刷新", { error });
    }
  }
  stopWatching() {
    this.watcher?.close();
    this.watcher = undefined;
    for (const timer of this.fileTimers.values()) clearTimeout(timer);
    this.fileTimers.clear();
  }
  private async transaction<T>(operation: () => Promise<T>): Promise<T> {
    const key = this.rootKey;
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(operation);
    queues.set(key, task);
    void task
      .finally(() => {
        if (queues.get(key) === task) queues.delete(key);
      })
      .catch(() => {});
    return task;
  }
  private async readRecord(id: string): Promise<RecordFile | null> {
    identity(id);
    const raw = await this.optional(`agent-manager/repository/${id}.json`);
    if (raw === null) return null;
    try {
      const record = JSON.parse(raw) as RecordFile;
      if (
        record.schema !== 1 ||
        record.id !== id ||
        !Number.isSafeInteger(record.revision) ||
        record.revision < 1 ||
        !record.operations ||
        typeof record.operations !== "object" ||
        Array.isArray(record.operations) ||
        (record.importShortIds !== undefined &&
          (!Array.isArray(record.importShortIds) ||
            !record.importShortIds.every(isAgentShortId))) ||
        !record.projection
      )
        throw new Error();
      if (record.document) document(record.document, id);
      else if (record.document !== null) throw new Error();
      return record;
    } catch (error) {
      if (
        error instanceof AgentRepositoryError &&
        error.code === "UNSUPPORTED_AGENT_SCHEMA"
      )
        throw error;
      return fail(
        "AGENT_RECORD_CORRUPT",
        "智能体仓储文件损坏，原文件已保留，请检查备份"
      );
    }
  }
  async listAssetIdentities(): Promise<AssetIdentity[]> {
    await this.initialize();
    return this.transaction(async () => [...this.shortIds.identities.values()]);
  }
  async reserveLibraryCodes(requested: Map<string, string | undefined>) {
    await this.initialize();
    return this.transaction(async () => {
      for (const [id, code] of requested) {
        if (code) continue;
        const next = allocateShortId(this.shortIds);
        this.shortIds.used.add(next);
        requested.set(id, next);
      }
    });
  }
  async trashBatches(id?: string) {
    await this.initialize();
    return this.transaction(async () => {
      const result: TrashBatch[] = [];
      for (const key of id ? [id] : this.trashOwners) {
        if (this.trashOwners.has(key))
          result.push(...((await this.readRecord(key))?.trash ?? []));
      }
      return result;
    });
  }
  async heldFiles(id: string) {
    return new Set(
      (await this.trashBatches(id)).flatMap((b) => b.items.flatMap(trashPaths))
    );
  }
  async processBatch(
    id: string,
    batchId: string,
    selection: RestoreSelection,
    operationId: string,
    purge?: (file: string) => Promise<void>
  ) {
    await this.initialize();
    return this.transaction(async () => {
      const record = await this.readRecord(id);
      const batch = record?.trash?.find((b) => b.id === batchId);
      if (!record || !batch) throw Error("这批素材已处理，请刷新");
      const doc = this.snapshot(record);
      if (!doc && !purge) throw Error("原库已移除，请另存素材");
      const result = await recoverBatch(
        this.root,
        doc ?? { id, name: batch.name },
        batch,
        selection,
        purge,
        record.trash
      );
      if (result.count) {
        record.trash = record.trash!.filter((b) => b.items.length);
        if (purge) await this.commit(record);
        else
          await this.writeDocument(
            document(doc, id),
            record,
            operationId,
            hash(operationId)
          );
      }
      return result;
    });
  }
  private indexShortIds(record: RecordFile) {
    if (record.trash?.length) this.trashOwners.add(record.id);
    else this.trashOwners.delete(record.id);
    this.observed.set(record.id, record.revision);
    const index = this.shortIds;
    const agent = record.document;
    if (agent) {
      const { id, shortId, name, displayName } = agent;
      index.identities.set(id, { id, shortId, name, displayName });
    } else index.identities.delete(record.id);
    const code = agent?.shortId ?? record.shortId;
    if (isAgentShortId(code)) index.used.add(code);
    if (Array.isArray(record.importShortIds))
      for (const referenced of record.importShortIds)
        if (isAgentShortId(referenced)) index.used.add(referenced);
  }
  /** Reserve all new member identities before rewriting forward references in a batch. */
  async reserveImportShortIds(
    members: ReadonlyMap<string, string | undefined>
  ) {
    await this.initialize();
    return this.transaction(async () => {
      const index = this.shortIds;
      const shortIds = new Map<string, string>();
      const reserve = (id: string, code: string) => {
        index.reserved.set(id, code);
        index.reservedCodes.add(code);
        shortIds.set(id, code);
      };
      // Give available package codes priority over generated fallback codes.
      for (const [id, preferred] of members) {
        if (
          isAgentShortId(preferred) &&
          !index.used.has(preferred) &&
          !index.reservedCodes.has(preferred)
        )
          reserve(id, preferred);
      }
      for (const id of members.keys())
        if (!shortIds.has(id)) reserve(id, allocateShortId(index));
      return {
        shortIds,
        release: () => {
          for (const [id, code] of shortIds) {
            index.reserved.delete(id);
            index.reservedCodes.delete(code);
          }
        },
      };
    });
  }
  private async commit(record: RecordFile, removedBindings: string[] = []) {
    record.operations = boundedOperationReceipts(record.operations);
    await writeAtomic(
      await this.filename(record.id),
      JSON.stringify(record, null, 2)
    );
    this.indexShortIds(record);
    if (record.document && removedBindings.length) {
      const changes =
        this.pendingMigrations.get(record.id)?.changes ?? new Set<string>();
      removedBindings.forEach((change) => changes.add(change));
      this.pendingMigrations.set(record.id, {
        name: record.document.name,
        changes,
      });
    }
    try {
      this.changed?.();
    } catch (error) {
      this.logger.warn("智能体已保存，变更通知待窗口刷新", { error });
    }
  }
  private snapshot(record: RecordFile): ChatAgent | null {
    if (!record.document) return null;
    const agent = document(record.document, record.id);
    const code = this.shortIds.identities.get(record.id)?.shortId;
    if (code) agent.shortId = code;
    else delete agent.shortId;
    // 只归一化快照，读取旧角色时保持原版本与外部文件不变。
    ensureAgentAssetEntryIds(agent);
    groupIdentities(agent);
    migrateDistilleryAgentConfig(agent.toolCallConfig);
    migrateSkillAgentConfig(agent.toolCallConfig);
    return { ...agent, repositoryRevision: record.revision };
  }
  private async backup(id: string, raw: string) {
    const target = this.safe(
      `agent-manager/repository-backups/${id}/${hash(raw)}.json`
    );
    await writeAtomic(target, raw);
  }
  private projectionPath(id: string) {
    return this.safe(`agent-manager/agents/${id}/agent.json`);
  }
  private async materialize(record: RecordFile) {
    const relative = `agent-manager/agents/${record.id}/agent.json`;
    return materializeJsonProjection(
      this.safe(relative),
      await this.optional(relative),
      record,
      (digest) =>
        this.optional(
          `agent-manager/repository-backups/${record.id}/${digest}.json`
        ),
      () =>
        fail(
          "AGENT_EXTERNAL_CHANGED",
          "配置文件有外部改动，请保留草稿并刷新配置后合并"
        )
    );
  }
  /** Read external edits even after a missed event. Keep the last accepted document on parse or review errors. */
  private async syncFile(record: RecordFile): Promise<RecordFile> {
    const { id } = record;
    const raw = await this.optional(`agent-manager/agents/${id}/agent.json`);
    const { state } = await this.inspectProjection(record, raw);
    if (state === "pending") await this.materialize(record);
    if (state !== "conflict" || raw === null) return record;
    const current = this.snapshot(record)!;
    const candidate = document(parseProjection(raw), id);
    if (!acceptsFileEdit(current, candidate))
      return fail(
        "AGENT_EXTERNAL_CHANGED",
        `「${current.displayName || current.name}」有外部配置改动，请选择「从配置文件刷新」核对`
      );
    if (current.lastUsedAt) candidate.lastUsedAt = current.lastUsedAt;
    else delete candidate.lastUsedAt;
    const next = {
      ...record,
      document: candidate,
      revision: record.revision + 1,
      projection: importedProjection(raw),
    };
    await this.commit(next);
    return next;
  }
  private async materializeCleanup(record: RecordFile) {
    await this.materialize(record).catch((error) =>
      this.logger.warn("旧工具绑定已清理，智能体配置文件同步待重试", {
        id: record.id,
        error,
      })
    );
  }
  private inspectProjection(record: RecordFile, raw: string | null) {
    const { id } = record;
    return inspectJsonProjection(
      this.projectionPath(id),
      raw,
      record,
      (digest) =>
        this.optional(`agent-manager/repository-backups/${id}/${digest}.json`)
    );
  }
  private async migrateSavedDocument(record: RecordFile, shortId: string) {
    if (!record.document) return;
    const { id } = record;
    const cleaned = structuredClone(record.document);
    cleaned.shortId = shortId;
    const removed = pruneRetiredAgentBindings(cleaned);
    if (!removed.length) {
      if (record.document.shortId !== shortId)
        await this.commit({ ...record, document: cleaned });
      return;
    }
    const raw = await this.optional(`agent-manager/agents/${id}/agent.json`);
    const { state, observed } = await this.inspectProjection(record, raw);
    // Preserve an external edit and still accept the migration in the repository.
    const next = {
      ...record,
      document: cleaned,
      revision: record.revision + 1,
      projection: await pendingProjection(
        this.projectionPath(id),
        state === "conflict" ? null : observed,
        cleaned
      ),
    };
    await this.commit(next, removed);
    await this.materializeCleanup(next);
  }
  private async migrateOwnedAvatar(
    agent: ChatAgent,
    sourceBase: string,
    preview: boolean
  ) {
    const icon = agent.icon?.trim().replace(/^"(.*)"$/, "$1");
    if (!icon) return;
    let source: string, destination: string;
    if (icon.startsWith("appdata://")) {
      source = icon.slice("appdata://".length).replace(/\\/g, "/");
      if (!/^(agent-manager|llm-chat)\/agents\//.test(source)) return;
      if (source.startsWith(`agent-manager/agents/${agent.id}/`)) return;
      destination = `avatar-${hash(source).slice(0, 16)}${path.extname(source)}`;
    } else {
      if (
        /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(icon) ||
        icon.startsWith("/") ||
        icon.startsWith("\\")
      )
        return;
      source = `${sourceBase}/${icon.replace(/\\/g, "/")}`;
      destination = icon.replace(/\\/g, "/");
    }
    const from = this.safe(source);
    const to = this.safe(`agent-manager/agents/${agent.id}/${destination}`);
    if (from === to) return;
    let stat;
    try {
      stat = await fs.stat(from);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (!stat.isFile()) return;
    if (!preview) {
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      });
    }
    agent.icon = destination;
    if (agent.avatarHistory && !agent.avatarHistory.includes(destination))
      agent.avatarHistory.push(destination);
  }
  private async normalize(
    raw: string,
    id: string,
    sourceBase = `agent-manager/agents/${id}`,
    preview = false
  ): Promise<ChatAgent> {
    const agent = parseProjection(raw) as ChatAgent;
    if (!agent || typeof agent !== "object" || Array.isArray(agent))
      fail("INVALID_AGENT", "智能体配置格式无效");
    agent.id = id;
    migrateAgent(agent);
    if (agent.category) {
      const labels = Object.entries(AgentCategoryLabels).find(
        ([, label]) => label === agent.category
      );
      const legacy: Record<string, AgentCategory> = {
        工具: AgentCategory.Workflow,
        编程: AgentCategory.Expert,
        写作: AgentCategory.Creative,
        角色扮演: AgentCategory.Character,
        助手: AgentCategory.Assistant,
      };
      agent.category = (labels?.[0] ??
        legacy[agent.category] ??
        agent.category) as AgentCategory;
    }
    await this.migrateOwnedAvatar(agent, sourceBase, preview);
    if (!agent.avatarHistory) {
      const entries = await this.entries(`agent-manager/agents/${id}`);
      agent.avatarHistory = entries
        .filter(
          (entry) =>
            entry.isFile() && /\.(png|jpe?g|gif|webp|svg)$/i.test(entry.name)
        )
        .map((entry) => entry.name);
    }
    return document(agent, id);
  }
  private async entries(relative: string) {
    try {
      return await fs.readdir(this.safe(relative), {
        withFileTypes: true,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  private async copyAssets(source: string, destination: string) {
    for (const entry of await this.entries(source)) {
      if (
        entry.name === "agent.json" ||
        entry.name === ".migration_in_progress"
      )
        continue;
      const from = this.safe(`${source}/${entry.name}`);
      const to = this.safe(`${destination}/${entry.name}`);
      if (entry.isSymbolicLink())
        fail("AGENT_ASSET_LINK", "历史智能体资产包含链接，请检查后重新迁移");
      if (entry.isDirectory())
        await this.copyAssets(
          `${source}/${entry.name}`,
          `${destination}/${entry.name}`
        );
      else if (entry.isFile()) {
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs
          .copyFile(from, to, fs.constants.COPYFILE_EXCL)
          .catch((error) => {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          });
      }
    }
  }
  initialize(): Promise<void> {
    if (!this.initialized) {
      const pending = this.transaction(async () => {
        this.issues = [];
        const candidates = new Map<string, string[]>();
        for (const base of [
          "agent-manager/agents",
          "llm-chat/agents",
          "llm-chat/agents.migrated.bak",
        ]) {
          for (const entry of (await this.entries(base)).sort(
            (a, b) => Number(b.isDirectory()) - Number(a.isDirectory())
          )) {
            const id = entry.isDirectory()
              ? entry.name
              : entry.isFile() && entry.name.endsWith(".json")
                ? entry.name.slice(0, -5)
                : null;
            if (!id || id.startsWith(".")) continue;
            try {
              identity(id);
            } catch {
              this.issues.push({
                id,
                message: "历史智能体标识无效，原文件已保留",
              });
              continue;
            }
            if (
              entry.isDirectory() &&
              (await this.optional(`${base}/${id}/agent.json`)) === null
            )
              continue;
            const values = candidates.get(id) ?? [];
            values.push(
              entry.isDirectory()
                ? `${base}/${id}/agent.json`
                : `${base}/${id}.json`
            );
            candidates.set(id, values);
          }
        }
        for (const base of ["agent-manager", "llm-chat"]) {
          const index = await this.optional(`${base}/agents-index.json`);
          if (!index) continue;
          const parsed = JSON.parse(index) as {
            agents?: Array<{ id: string }>;
          };
          if (!Array.isArray(parsed.agents))
            fail("AGENT_INDEX_CORRUPT", "智能体索引格式损坏，原文件已保留");
          for (const item of parsed.agents!) {
            identity(item.id);
            if (!candidates.has(item.id)) candidates.set(item.id, []);
          }
        }
        for (const entry of await this.entries("agent-manager/repository")) {
          if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
          const id = entry.name.slice(0, -5);
          if (!candidates.has(id)) candidates.set(id, []);
        }
        const records = new Map<string, RecordFile | null>();
        const owners = new Map<string, string>();
        const index = this.shortIds;
        index.used.clear();
        this.trashOwners.clear();
        try {
          const catalog = await this.optional(
            "llm-chat/materials/libraries.json"
          );
          if (catalog)
            for (const library of Object.values(
              JSON.parse(catalog) as Record<string, { shortId: string }>
            ))
              if (isAgentShortId(library.shortId))
                index.used.add(library.shortId);
        } catch (error) {
          this.logger.warn("读取图库短码失败", { error });
        }
        index.identities.clear();
        for (const id of candidates.keys()) {
          try {
            const record = await this.readRecord(id);
            records.set(id, record);
            if (record) this.indexShortIds(record);
            const code = record?.document?.shortId ?? record?.shortId;
            if (
              isAgentShortId(code) &&
              (!owners.has(code) || record?.document === null)
            )
              owners.set(code, id);
          } catch (error) {
            this.issues.push({
              id,
              message:
                error instanceof Error ? error.message : "读取智能体失败",
            });
          }
        }
        for (const [id, sources] of candidates) {
          const existing = records.get(id);
          // Tombstones and unreadable records take priority over legacy sources.
          if (existing === undefined || existing?.document === null) continue;
          for (const source of sources) {
            if (
              !source.endsWith("/agent.json") ||
              source === `agent-manager/agents/${id}/agent.json`
            )
              continue;
            try {
              await this.copyAssets(
                source.slice(0, -11),
                `agent-manager/agents/${id}`
              );
            } catch (error) {
              this.issues.push({
                id,
                message:
                  error instanceof Error
                    ? error.message
                    : "历史智能体资产迁移失败，请检查目录权限后重试",
              });
            }
          }
          if (existing?.document) {
            const code = existing.document.shortId;
            const shortId =
              isAgentShortId(code) && owners.get(code) === id
                ? code
                : allocateShortId(index);
            try {
              await this.migrateSavedDocument(existing, shortId);
            } catch (error) {
              if (code !== shortId) {
                delete index.identities.get(id)?.shortId;
                this.issues.push({
                  id,
                  message: "角色短 ID 暂未保存，请检查目录权限后重试",
                });
              }
              this.logger.warn("角色配置迁移失败", { id, error });
            }
            continue;
          }
          let migrated = false;
          for (const source of sources) {
            const raw = await this.optional(source);
            if (raw === null) continue;
            try {
              const agent = await this.normalize(
                raw,
                id,
                source.slice(0, source.lastIndexOf("/"))
              );
              agent.shortId = allocateShortId(
                index,
                isAgentShortId(agent.shortId) ? agent.shortId : undefined
              );
              await this.backup(id, raw);
              const projection = await this.optional(
                `agent-manager/agents/${id}/agent.json`
              );
              const before = projection === null ? null : hash(projection);
              const removed = pruneRetiredAgentBindings(agent);
              const currentSource =
                source === `agent-manager/agents/${id}/agent.json`;
              const publishCleanup =
                removed.length > 0 &&
                (projection === null || (currentSource && projection === raw));
              const record: RecordFile = {
                schema: 1,
                id,
                revision: 1,
                document: agent,
                // Keep historical sources untouched. The current source is already backed up.
                projection: publishCleanup
                  ? await pendingProjection(
                      this.projectionPath(id),
                      before,
                      agent
                    )
                  : { before, after: before ?? hash(encodeProjection(agent)) },
                operations: {},
              };
              await this.commit(record, removed);
              if (publishCleanup) await this.materializeCleanup(record);
              migrated = true;
              break;
            } catch (error) {
              this.logger.warn("历史智能体迁移失败，保留原文件", {
                id,
                source,
                error,
              });
            }
          }
          if (!migrated)
            this.issues.push({
              id,
              message: "历史智能体详情暂时不可读，原文件已保留",
            });
        }
      });
      this.initialized = pending;
      void pending.catch(() => {
        if (this.initialized === pending) this.initialized = undefined;
      });
    }
    return this.initialized;
  }
  private async readUsage(): Promise<Record<string, string>> {
    const raw = await this.optional("agent-manager/state/usage.json");
    if (!raw) return {};
    const entries = JSON.parse(raw);
    return Object.fromEntries(
      Object.entries(entries).filter(
        (pair): pair is [string, string] =>
          typeof pair[1] === "string" && Number.isFinite(Date.parse(pair[1]))
      )
    );
  }
  async markUsed(id: string): Promise<string> {
    identity(id);
    await this.initialize();
    return this.transaction(async () => {
      if (!this.shortIds.identities.has(id))
        return fail("AGENT_NOT_FOUND", "智能体已删除");
      const usage = await this.readUsage();
      const now = new Date().toISOString();
      await writeAtomic(
        this.safe("agent-manager/state/usage.json"),
        JSON.stringify({ ...usage, [id]: now })
      );
      return now;
    });
  }
  async list(takeCleanupNotice = false): Promise<AgentRepositorySnapshot> {
    await this.initialize();
    return this.transaction(async () => {
      const agents: ChatAgent[] = [];
      const issues = [...this.issues];
      for (const entry of await this.entries("agent-manager/repository")) {
        if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
        const id = entry.name.slice(0, -5);
        try {
          const record = await this.readRecord(id);
          if (record?.document) {
            const synced = await this.syncFile(record).catch((error) => {
              issues.push({
                id,
                message:
                  error instanceof Error ? error.message : "配置文件同步失败",
              });
              return record;
            });
            agents.push(this.snapshot(synced)!);
          }
        } catch (error) {
          issues.push({
            id,
            message: error instanceof Error ? error.message : "读取智能体失败",
          });
        }
      }
      const retiredBindingsCleanup =
        takeCleanupNotice && this.pendingMigrations.size
          ? {
              agents: Array.from(
                this.pendingMigrations.values(),
                ({ name, changes }) => ({ name, changes: [...changes] })
              ),
            }
          : undefined;
      if (retiredBindingsCleanup) this.pendingMigrations.clear();
      return {
        agents,
        usage: await this.readUsage().catch((error) => {
          this.logger.warn("读取智能体使用记录失败", { error });
          return {};
        }),
        ...(retiredBindingsCleanup ? { retiredBindingsCleanup } : {}),
        indexedCount: new Set([
          ...agents.map((agent) => agent.id),
          ...issues.map((issue) => issue.id),
        ]).size,
        issues,
      };
    });
  }
  async get(id: string): Promise<ChatAgent | null> {
    await this.initialize();
    return this.transaction(async () => {
      const record = await this.readRecord(id);
      if (!record?.document) return null;
      return this.snapshot(await this.syncFile(record).catch(() => record));
    });
  }
  private operation(
    command: { operationId: string; expectedRevision: number | null },
    allowCreate = false
  ) {
    identity(command.operationId);
    revision(command.expectedRevision, allowCreate);
  }
  private replay(
    record: RecordFile | null,
    operationId: string,
    fingerprint: string
  ) {
    const previous = record?.operations[operationId];
    if (
      !previous ||
      !Object.prototype.hasOwnProperty.call(record!.operations, operationId)
    )
      return null;
    if (previous.fingerprint !== fingerprint)
      fail("AGENT_OPERATION_REUSED", "保存请求标识重复，请重新提交");
    return previous.receipt;
  }
  private compare(record: RecordFile | null, expected: number | null) {
    if (record?.document === null || (record?.revision ?? null) !== expected)
      fail(
        "AGENT_REVISION_CONFLICT",
        "智能体已在其他窗口更新，请保留草稿并重新加载后合并"
      );
  }
  async patch(command: AgentPatchCommand): Promise<ChatAgent> {
    this.operation(command);
    identity(command.id);
    const { id, edits, operationId } = command;
    if (
      !Array.isArray(edits) ||
      edits.some((edit) => !edit || typeof edit.key !== "string")
    )
      return fail("INVALID_AGENT_COMMAND", "智能体修改内容无效");
    const fingerprint = hash(
      stableJson([
        "patch",
        id,
        command.expectedRevision,
        edits,
      ] as unknown as JsonValue)
    );
    await this.initialize();
    return this.transaction(async () => {
      const stored = await this.readRecord(id);
      if (!stored?.document)
        return fail("AGENT_NOT_FOUND", "智能体已删除，请保留草稿");
      if (this.replay(stored, operationId, fingerprint))
        return this.snapshot(stored)!;
      const record = await this.syncFile(stored);
      const latest = this.snapshot(record)!;
      // Compare just the fields the caller saw. Unrelated changes already belong to latest.
      const side = (which: "before" | "after") => ({
        ...latest,
        ...Object.fromEntries(edits.map((edit) => [edit.key, edit[which]])),
      });
      const base = side("before"),
        draft = side("after");
      const keys = new Set(edits.map(({ key }) => key));
      if (changedAgentFields(base, draft).some((key) => !keys.has(key)))
        return fail(
          "INVALID_AGENT_COMMAND",
          "智能体关联设置缺失，请重新打开编辑器"
        );
      const { merged, overlaps } = mergeAgentConfig(base, draft, latest);
      if (overlaps)
        return fail(
          "AGENT_REVISION_CONFLICT",
          "同一项设置已有其他修改，请核对后再保存"
        );
      if (!changedAgentFields(latest, merged).length) return latest;
      const saved = await this.writeDocument(
        document(merged, id),
        record,
        operationId,
        fingerprint
      );
      return this.snapshot(saved)!;
    });
  }
  async save(
    command: AgentWriteCommand,
    importReferences?: ReadonlySet<string>,
    actor?: string
  ): Promise<AgentWriteReceipt> {
    this.operation(command, true);
    identity(command.agent?.id);
    const agent = document(command.agent, command.agent.id);
    const fingerprint = hash(
      stableJson([
        "save",
        command.expectedRevision,
        agent,
      ] as unknown as JsonValue)
    );
    await this.initialize();
    return this.transaction(async () => {
      const record = await this.readRecord(agent.id);
      const replay = this.replay(record, command.operationId, fingerprint);
      if (replay)
        return {
          ...replay,
          shortId:
            replay.shortId ?? this.shortIds.identities.get(agent.id)?.shortId,
        };
      this.compare(record, command.expectedRevision);
      const saved = await this.writeDocument(
        agent,
        record,
        command.operationId,
        fingerprint,
        importReferences,
        actor
      );
      return saved.operations[command.operationId].receipt;
    });
  }
  private async writeDocument(
    agent: ChatAgent,
    record: RecordFile | null,
    operationId: string,
    fingerprint: string,
    importReferences?: ReadonlySet<string>,
    actor?: string
  ): Promise<RecordFile> {
    const before = record ? await this.materialize(record) : null;
    if (
      !record &&
      (await this.optional(`agent-manager/agents/${agent.id}/agent.json`)) !==
        null
    )
      fail("AGENT_EXTERNAL_CHANGED", "该智能体已有配置文件，请先导入配置");
    const index = this.shortIds;
    agent.shortId =
      index.identities.get(agent.id)?.shortId ??
      index.reserved.get(agent.id) ??
      allocateShortId(index);
    const importShortIds = new Set(record?.importShortIds);
    for (const code of importReferences ?? [])
      if (
        code !== agent.shortId &&
        index.reservedCodes.has(code) &&
        !index.used.has(code)
      )
        importShortIds.add(code);
    const receipt = {
      id: agent.id,
      shortId: agent.shortId,
      revision: (record?.revision ?? 0) + 1,
      deleted: false,
    };
    // 旧条目在读取时已补齐；保存时还缺 ID 的是新建条目。保留原请求指纹以便重放。
    for (const asset of agent.assets ?? [])
      asset.entryId ||= crypto.randomUUID();
    ensureAgentAssetEntryIds(agent);
    const previous = record ? this.snapshot(record) : null;
    groupIdentities(agent, previous ?? undefined);
    const batch =
      previous && !importReferences
        ? await captureTrash(this.root, previous, agent, actor)
        : undefined;
    if (batch) Object.assign(receipt, { trash: batchReceipt(batch) });
    const removed = pruneRetiredAgentBindings(agent);
    const next: RecordFile = {
      schema: 1,
      id: agent.id,
      revision: receipt.revision,
      document: agent,
      ...(batch || record?.trash?.length
        ? { trash: [...(record?.trash ?? []), ...(batch ? [batch] : [])] }
        : {}),
      ...(importShortIds.size ? { importShortIds: [...importShortIds] } : {}),
      projection: await pendingProjection(
        this.projectionPath(agent.id),
        before,
        agent
      ),
      operations: boundedOperationReceipts(record?.operations, {
        id: operationId,
        value: { fingerprint, receipt },
      }),
    };
    await this.commit(next, removed);
    // The envelope is already durable. A projection failure must not turn acceptance into a reported rejection.
    await this.materialize(next).catch((error) =>
      this.logger.warn("智能体已保存，配置文件同步待重试", {
        id: next.id,
        error,
      })
    );
    return next;
  }
  /** Internal bundled-default admission. Saved entities win; an explicit deletion can be reset. */
  async materializeMissing(input: ChatAgent): Promise<void> {
    identity(input.id);
    const agent = ensureAgentAssetEntryIds(document(input, input.id));
    await this.initialize();
    return this.transaction(async () => {
      const record = await this.readRecord(agent.id);
      if (record?.document) return;
      const external = await this.optional(
        `agent-manager/agents/${agent.id}/agent.json`
      );
      if (!record && external !== null)
        fail("AGENT_EXTERNAL_CHANGED", "该智能体已有配置文件，请先导入配置");
      agent.shortId = record?.shortId ?? allocateShortId(this.shortIds);
      const removed = pruneRetiredAgentBindings(agent);
      const next: RecordFile = {
        schema: 1,
        id: agent.id,
        revision: (record?.revision ?? 0) + 1,
        document: agent,
        ...(record?.trash ? { trash: record.trash } : {}),
        ...(record?.importShortIds?.length
          ? { importShortIds: record.importShortIds }
          : {}),
        projection: await pendingProjection(
          this.projectionPath(agent.id),
          external === null ? null : hash(external),
          agent
        ),
        operations: record?.operations ?? {},
      };
      await this.commit(next, removed);
      await this.materialize(next).catch((error) =>
        this.logger.warn("内置智能体已保存，配置文件同步待重试", {
          id: next.id,
          error,
        })
      );
    });
  }
  async delete(command: AgentIdentityCommand): Promise<AgentWriteReceipt> {
    this.operation(command);
    identity(command.id);
    const fingerprint = hash(
      stableJson(["delete", command.id, command.expectedRevision])
    );
    await this.initialize();
    return this.transaction(async () => {
      const record = await this.readRecord(command.id);
      const replay = this.replay(record, command.operationId, fingerprint);
      if (replay) return replay;
      this.compare(record, command.expectedRevision);
      if (!record) return fail("AGENT_NOT_FOUND", "智能体已删除");
      const receipt = {
        id: command.id,
        revision: record.revision + 1,
        deleted: true,
      };
      await this.commit({
        ...record,
        revision: receipt.revision,
        shortId: this.shortIds.identities.get(record.id)?.shortId,
        document: null,
        operations: boundedOperationReceipts(record.operations, {
          id: command.operationId,
          value: { fingerprint, receipt },
        }),
      });
      return receipt;
    });
  }
  async previewFile(id: string) {
    identity(id);
    await this.initialize();
    return this.transaction(async () => {
      const record = await this.readRecord(id);
      if (!record?.document) return fail("AGENT_NOT_FOUND", "智能体已删除");
      const raw = await this.optional(`agent-manager/agents/${id}/agent.json`);
      if (raw === null)
        return fail(
          "AGENT_FILE_MISSING",
          "找不到智能体配置文件，请检查文件位置"
        );
      const agent = await this.normalize(raw, id, undefined, true);
      pruneRetiredAgentBindings(agent);
      return {
        document: this.snapshot({ ...record, document: agent })!,
        fileHash: hash(raw),
      };
    });
  }
  async refreshFile(
    command: AgentIdentityCommand & { expectedFileHash?: string }
  ): Promise<AgentRepositoryRpc["agents.refreshFile"]["result"]> {
    this.operation(command);
    identity(command.id);
    await this.initialize();
    return this.transaction(async () => {
      const record = await this.readRecord(command.id);
      const fingerprint = hash(
        stableJson([
          "refresh",
          command.id,
          command.expectedRevision,
          ...(command.expectedFileHash !== undefined
            ? [command.expectedFileHash]
            : []),
        ])
      );
      if (this.replay(record, command.operationId, fingerprint))
        return {
          agent: this.snapshot(record!),
          missing: false,
          removed: false as const,
        };
      if (!record?.document) return fail("AGENT_NOT_FOUND", "智能体已删除");
      const raw = await this.optional(
        `agent-manager/agents/${command.id}/agent.json`
      );
      if (raw === null)
        return { agent: null, missing: true, removed: false as const };
      const { state, observed } = await this.inspectProjection(record, raw);
      // A plain reload of an already published file is a read, even for a stale window.
      // Accepting a preview or importing an external edit still pins the reviewed revision.
      if (state === "conflict" || command.expectedFileHash !== undefined)
        this.compare(record, command.expectedRevision);
      if (
        command.expectedFileHash !== undefined &&
        observed !== command.expectedFileHash
      )
        fail("AGENT_EXTERNAL_CHANGED", "文件再次发生变化，请核对最新内容");
      if (state === "pending") await this.materialize(record);
      if (state !== "conflict")
        return {
          agent: this.snapshot(record),
          missing: false,
          removed: false as const,
        };
      if (command.expectedFileHash === undefined) {
        const candidate = await this.normalize(
          raw,
          command.id,
          undefined,
          true
        );
        pruneRetiredAgentBindings(candidate);
        const changes = permissionChanges(this.snapshot(record)!, candidate);
        if (changes.length)
          return {
            agent: null,
            missing: false,
            removed: false,
            review: { revision: record.revision, fileHash: hash(raw), changes },
          };
      }
      const agent = await this.normalize(raw, command.id);
      agent.shortId =
        this.shortIds.identities.get(command.id)?.shortId ??
        allocateShortId(this.shortIds);
      const removed = pruneRetiredAgentBindings(agent);
      const receipt = {
        id: command.id,
        revision: record.revision + 1,
        deleted: false,
      };
      const next: RecordFile = {
        ...record,
        revision: receipt.revision,
        document: agent,
        projection: removed.length
          ? await pendingProjection(
              this.projectionPath(command.id),
              hash(raw),
              agent
            )
          : importedProjection(raw),
        operations: boundedOperationReceipts(record.operations, {
          id: command.operationId,
          value: { fingerprint, receipt },
        }),
      };
      await this.commit(next, removed);
      if (removed.length) await this.materializeCleanup(next);
      return {
        agent: this.snapshot(next),
        missing: false,
        removed: false as const,
      };
    });
  }
}

export { document as validateAgentDocument };
