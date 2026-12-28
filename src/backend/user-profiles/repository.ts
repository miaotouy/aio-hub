// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import {
  encodeProjection,
  hash,
  importedProjection,
  materializeJsonProjection,
  parseProjection,
  pendingProjection,
  type JsonProjection,
} from "../storage/json-projection";
import { boundedOperationReceipts } from "../storage/operation-receipts";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { stableJson } from "../../shared/runtime/json";
import { isEntityId } from "../../shared/runtime/entity-id";
import type { JsonValue } from "../../shared/runtime/tools";
import type {
  UserProfileWriteCommand,
  UserProfileIdentityCommand,
  UserProfileSelectionCommand,
  UserProfileReceipt,
  UserProfileRepositorySnapshot,
  UserProfileRepositoryRpc,
} from "../../shared/runtime/user-profiles";
import {
  createDefaultUserProfileConfig,
  type UserProfile,
} from "../../shared/user-profiles/types";
import { assertJson } from "../tools/types";
import { createModuleLogger } from "../logging";

export class UserProfileRepositoryError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "UserProfileRepositoryError";
  }
}
function fail(code: string, message: string): never {
  throw new UserProfileRepositoryError(code, message);
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const own = <T>(record: Record<string, T>, id: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(record, id) ? record[id] : undefined;
const queues = new Map<string, Promise<unknown>>();
const base = "user-profile-manager";
const filename = `${base}/repository.json`;
interface ProfileRecord {
  revision: number;
  document: UserProfile | null;
  projection: JsonProjection;
}
interface State {
  schema: 1;
  profiles: Record<string, ProfileRecord>;
  globalProfileId: string | null;
  settingsRevision: number;
  operations: Record<
    string,
    { fingerprint: string; receipt: UserProfileReceipt }
  >;
  issues: UserProfileRepositorySnapshot["issues"];
}
function identity(value: unknown): asserts value is string {
  if (!isEntityId(value)) fail("INVALID_USER_PROFILE_ID", "用户档案标识无效");
}
function revision(value: unknown, allowNull = false) {
  if (allowNull && value === null) return;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    fail("INVALID_USER_PROFILE_REVISION", "请重新加载用户档案后重试");
}
function document(value: unknown, id: string): UserProfile {
  assertJson(value);
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("INVALID_USER_PROFILE", "用户档案格式无效");
  const profile = clone(value) as unknown as UserProfile;
  if (
    profile.id !== id ||
    typeof profile.name !== "string" ||
    !profile.name.trim() ||
    typeof profile.createdAt !== "string" ||
    !profile.createdAt.trim() ||
    typeof profile.content !== "string" ||
    !profile.regexConfig ||
    typeof profile.regexConfig !== "object" ||
    !Array.isArray(profile.regexConfig.presets)
  )
    fail("INVALID_USER_PROFILE", "用户档案尚未完整加载，请保留草稿并重新加载");
  for (const key of [
    "displayName",
    "icon",
    "portraitAsset",
    "lastUsedAt",
  ] as const)
    if (profile[key] !== undefined && typeof profile[key] !== "string")
      fail("INVALID_USER_PROFILE", "用户档案文本字段无效");
  if (profile.enabled !== undefined && typeof profile.enabled !== "boolean")
    fail("INVALID_USER_PROFILE", "用户档案启用状态无效");
  for (const key of [
    "avatarHistory",
    "worldbookIds",
    "quickActionSetIds",
  ] as const)
    if (
      profile[key] !== undefined &&
      (!Array.isArray(profile[key]) ||
        !profile[key]!.every((item) => typeof item === "string"))
    )
      fail("INVALID_USER_PROFILE", "用户档案关联列表无效");
  if (
    profile.richTextStyleBehavior !== undefined &&
    !["follow_agent", "custom"].includes(profile.richTextStyleBehavior)
  )
    fail("INVALID_USER_PROFILE", "用户档案样式设置无效");
  delete profile.repositoryRevision;
  const prefix = `appdata://${base}/user-profiles/${id}/`;
  if (profile.icon?.trim().startsWith(prefix))
    profile.icon = profile.icon.trim().slice(prefix.length);
  return profile;
}
/** One atomic envelope accepts profile edits and global selection together. External files remain editor projections. */
export class UserProfileRepository {
  private readonly logger = createModuleLogger("backend/user-profiles");
  private pending = new Set<Promise<unknown>>();
  private stopping = false;
  private usageReceipts = new Map<
    string,
    { fingerprint: string; receipt: UserProfileReceipt }
  >();
  constructor(
    private readonly root: string,
    private readonly onChanged?: () => void
  ) {}
  private safe(relative: string) {
    return applicationPath(this.root, relative);
  }
  private async optional(relative: string): Promise<string | null> {
    try {
      return await fs.readFile(this.safe(relative), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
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
  private transaction<T>(operation: (state: State) => Promise<T>): Promise<T> {
    if (this.stopping)
      return Promise.reject(
        new UserProfileRepositoryError(
          "USER_PROFILES_STOPPED",
          "用户档案后台正在退出"
        )
      );
    const key =
      process.platform === "win32"
        ? path.resolve(this.root).toLowerCase()
        : path.resolve(this.root);
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => operation(await this.read()));
    queues.set(key, task);
    this.pending.add(task);
    void task
      .finally(() => {
        this.pending.delete(task);
        if (queues.get(key) === task) queues.delete(key);
      })
      .catch(() => {});
    return task;
  }
  private async read(): Promise<State> {
    const raw = await this.optional(filename);
    if (raw === null) return this.migrate();
    try {
      const state = JSON.parse(raw) as State;
      if (
        state.schema !== 1 ||
        !state.profiles ||
        Array.isArray(state.profiles) ||
        typeof state.profiles !== "object" ||
        !state.operations ||
        Array.isArray(state.operations) ||
        typeof state.operations !== "object" ||
        !Array.isArray(state.issues)
      )
        throw new Error();
      revision(state.settingsRevision);
      for (const [id, record] of Object.entries(state.profiles)) {
        identity(id);
        revision(record.revision);
        if (
          !record.projection ||
          ![record.projection.before, record.projection.after].every(
            (v) => v === null || typeof v === "string"
          )
        )
          throw new Error();
        if (record.document !== null) document(record.document, id);
      }
      // A stale selection need not invalidate the other profiles. Keep the stored
      // ID intact until an explicit selection; report it only on the read view.
      if (state.globalProfileId !== null) identity(state.globalProfileId);
      return state;
    } catch {
      return fail(
        "USER_PROFILE_RECORD_CORRUPT",
        "用户档案仓储文件损坏，原文件已保留，请检查备份"
      );
    }
  }
  private async commit(state: State) {
    state.operations = boundedOperationReceipts(state.operations);
    await writeAtomic(this.safe(filename), JSON.stringify(state, null, 2));
  }
  private projection(id: string) {
    identity(id);
    return `${base}/user-profiles/${id}/profile.json`;
  }
  private snapshot(record?: ProfileRecord): UserProfile | null {
    return record?.document
      ? { ...clone(record.document), repositoryRevision: record.revision }
      : null;
  }
  private async backup(id: string, raw: string) {
    await writeAtomic(
      this.safe(`${base}/repository-backups/${id}/${hash(raw)}.json`),
      raw
    );
  }
  private async materialize(id: string, record: ProfileRecord) {
    const relative = this.projection(id);
    return materializeJsonProjection(
      this.safe(relative),
      await this.optional(relative),
      record,
      (digest) =>
        this.optional(`${base}/repository-backups/${id}/${digest}.json`),
      () =>
        fail(
          "USER_PROFILE_EXTERNAL_CHANGED",
          "档案文件有外部改动，请保留草稿并刷新配置后合并"
        )
    );
  }
  private async copyAssets(source: string, destination: string) {
    for (const entry of await this.entries(source)) {
      if (["profile.json", ".migration_in_progress"].includes(entry.name))
        continue;
      const from = this.safe(`${source}/${entry.name}`),
        to = this.safe(`${destination}/${entry.name}`);
      if (from === to) continue;
      if (entry.isSymbolicLink())
        fail(
          "USER_PROFILE_ASSET_LINK",
          "历史用户档案资产包含链接，请检查后重新迁移"
        );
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
  private async normalize(
    raw: string,
    id: string,
    preview = false
  ): Promise<UserProfile> {
    const value = parseProjection(raw);
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      (value.id && value.id !== id)
    )
      fail("INVALID_USER_PROFILE", "用户档案格式无效");
    const defaults = createDefaultUserProfileConfig();
    const profile: UserProfile = {
      ...defaults,
      ...value,
      id,
      createdAt: value.createdAt || new Date().toISOString(),
    };
    for (const [key, fallback] of Object.entries(defaults)) {
      if (value[key] === null || value[key] === undefined)
        Object.assign(profile, { [key]: fallback });
    }
    // Only owned application assets are read during automatic migration.
    const icon = profile.icon?.trim().replace(/^"(.*)"$/, "$1");
    if (icon?.startsWith("appdata://")) {
      const asset = icon.slice(10).replace(/\\/g, "/");
      if (
        /^(user-profile-manager|llm-chat)\/user-profiles\//.test(asset) &&
        !asset.startsWith(`${base}/user-profiles/${id}/`)
      ) {
        const name = `avatar-${hash(asset).slice(0, 16)}${path.extname(asset)}`;
        const from = this.safe(asset),
          to = this.safe(`${base}/user-profiles/${id}/${name}`);
        try {
          const info = await fs.stat(from);
          if (info.isFile()) {
            if (!preview) {
              await fs.mkdir(path.dirname(to), { recursive: true });
              await fs
                .copyFile(from, to, fs.constants.COPYFILE_EXCL)
                .catch((error) => {
                  if ((error as NodeJS.ErrnoException).code !== "EEXIST")
                    throw error;
                });
            }
            profile.icon = name;
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    }
    if (!value.avatarHistory)
      profile.avatarHistory = (
        await this.entries(`${base}/user-profiles/${id}`)
      )
        .filter(
          (entry) =>
            entry.isFile() &&
            /\.(png|jpe?g|webp|gif|svg|avif|ico)$/i.test(entry.name)
        )
        .map((entry) => entry.name);
    return document(profile, id);
  }
  private async migrate(): Promise<State> {
    const state: State = {
      schema: 1,
      profiles: {},
      globalProfileId: null,
      settingsRevision: 1,
      operations: {},
      issues: [],
    };
    const candidates = new Map<string, string[]>(),
      selections: string[] = [];
    for (const module of [base, "llm-chat"]) {
      const index =
        (await this.optional(`${module}/user-profiles-index.json`)) ??
        (await this.optional(`${module}/user-profiles-index.json.bak`));
      if (index !== null) {
        let parsed;
        try {
          parsed = JSON.parse(index);
          if (!Array.isArray(parsed.profiles)) throw new Error();
        } catch {
          return fail(
            "USER_PROFILE_INDEX_CORRUPT",
            "用户档案索引损坏，原文件已保留，请检查备份"
          );
        }
        await this.backup(`${module}-index`, index);
        for (const item of parsed.profiles) {
          identity(item?.id);
          if (!candidates.has(item.id)) candidates.set(item.id, []);
        }
        if (typeof parsed.globalProfileId === "string")
          selections.push(parsed.globalProfileId);
      }
      const directory = `${module}/user-profiles`;
      for (const entry of (await this.entries(directory)).sort(
        (a, b) => Number(b.isDirectory()) - Number(a.isDirectory())
      )) {
        const id = entry.isDirectory()
          ? entry.name
          : entry.isFile() && entry.name.endsWith(".json")
            ? entry.name.slice(0, -5)
            : null;
        if (!id || id.startsWith(".")) continue;
        identity(id);
        const sources = candidates.get(id) ?? [];
        sources.push(
          entry.isDirectory()
            ? `${directory}/${id}/profile.json`
            : `${directory}/${id}.json`
        );
        candidates.set(id, sources);
      }
    }
    for (const [id, sources] of candidates) {
      let accepted = false,
        failure: unknown;
      for (const source of sources) {
        const raw = await this.optional(source);
        if (raw === null) continue;
        try {
          for (const candidate of sources) {
            if (
              candidate.endsWith("/profile.json") &&
              candidate !== this.projection(id)
            )
              await this.copyAssets(
                candidate.slice(0, -13),
                `${base}/user-profiles/${id}`
              );
          }
          const profile = await this.normalize(raw, id);
          await this.backup(id, raw);
          const projection = await this.optional(this.projection(id)),
            before = projection === null ? null : hash(projection);
          Object.defineProperty(state.profiles, id, {
            enumerable: true,
            configurable: true,
            writable: true,
            value: {
              revision: 1,
              document: profile,
              projection: {
                before,
                after: before ?? hash(encodeProjection(profile)),
              },
            },
          });
          accepted = true;
          break;
        } catch (error) {
          failure = error;
        }
      }
      if (!accepted) {
        // An unreadable known entity is reserved until an explicit file refresh repairs it.
        Object.defineProperty(state.profiles, id, {
          enumerable: true,
          configurable: true,
          writable: true,
          value: {
            revision: 1,
            document: null,
            projection: { before: null, after: null },
          },
        });
        state.issues.push({
          id,
          message:
            failure instanceof Error
              ? failure.message
              : "用户档案详情暂时不可读，原文件已保留",
        });
      }
    }
    state.globalProfileId =
      selections.find((id) => own(state.profiles, id)?.document) ?? null;
    await this.commit(state);
    return state;
  }
  async list(): Promise<UserProfileRepositorySnapshot> {
    return this.transaction(async (state) => {
      const profiles: UserProfile[] = [],
        issues = [...state.issues];
      for (const [id, record] of Object.entries(state.profiles))
        if (record.document) {
          profiles.push(this.snapshot(record)!);
          await this.materialize(id, record).catch((error) =>
            issues.push({
              id,
              ...(error instanceof UserProfileRepositoryError
                ? { code: error.code }
                : {}),
              message:
                error instanceof Error ? error.message : "档案文件同步失败",
            })
          );
        }
      const selected = state.globalProfileId;
      const missing =
        selected !== null && !own(state.profiles, selected)?.document;
      if (missing && !issues.some((issue) => issue.id === selected))
        issues.push({
          id: selected,
          code: "USER_PROFILE_SELECTION_MISSING",
          message: "原全局用户档案已不可用，当前未使用全局档案，请重新选择。",
        });
      return {
        profiles,
        globalProfileId: missing ? null : selected,
        settingsRevision: state.settingsRevision,
        issues,
      };
    });
  }
  async get(id: string): Promise<UserProfile | null> {
    identity(id);
    return this.transaction(async (state) =>
      this.snapshot(own(state.profiles, id))
    );
  }
  async resolve(
    agentUserProfileId?: string | null
  ): Promise<UserProfile | null> {
    if (
      agentUserProfileId !== undefined &&
      agentUserProfileId !== null &&
      agentUserProfileId !== ""
    )
      identity(agentUserProfileId);
    return this.transaction(async (state) =>
      this.snapshot(
        (agentUserProfileId
          ? own(state.profiles, agentUserProfileId)
          : undefined
        )?.document
          ? own(state.profiles, agentUserProfileId!)
          : state.globalProfileId
            ? own(state.profiles, state.globalProfileId)
            : undefined
      )
    );
  }
  private replay(state: State, operationId: string, fingerprint: string) {
    const previous = own(state.operations, operationId);
    if (!previous) return null;
    if (previous.fingerprint !== fingerprint)
      fail("USER_PROFILE_OPERATION_REUSED", "用户档案操作标识重复，请重新提交");
    return previous.receipt;
  }
  private compare(record: ProfileRecord | undefined, expected: number | null) {
    if (record?.document === null || (record?.revision ?? null) !== expected)
      fail(
        "USER_PROFILE_REVISION_CONFLICT",
        "用户档案已在其他窗口更新，请保留草稿并重新加载后合并"
      );
  }
  private receipt(
    state: State,
    id: string | null,
    deleted = false
  ): UserProfileReceipt {
    return {
      id,
      revision: id ? own(state.profiles, id)!.revision : state.settingsRevision,
      deleted,
      globalProfileId: state.globalProfileId,
      settingsRevision: state.settingsRevision,
    };
  }
  private async accept(
    state: State,
    operationId: string,
    fingerprint: string,
    receipt: UserProfileReceipt
  ) {
    state.operations = boundedOperationReceipts(state.operations, {
      id: operationId,
      value: { fingerprint, receipt },
    });
    await this.commit(state);
    try {
      this.onChanged?.();
    } catch {
      /* Projection observers cannot reject accepted writes. */
    }
  }
  async save(command: UserProfileWriteCommand): Promise<UserProfileReceipt> {
    identity(command.operationId);
    identity(command.profile?.id);
    revision(command.expectedRevision, true);
    const profile = document(command.profile, command.profile.id),
      id = profile.id;
    const fingerprint = hash(
      stableJson([
        "save",
        command.expectedRevision,
        profile,
      ] as unknown as JsonValue)
    );
    return this.transaction(async (state) => {
      const replay = this.replay(state, command.operationId, fingerprint);
      if (replay) return replay;
      const previous = own(state.profiles, id);
      this.compare(previous, command.expectedRevision);
      const before = previous ? await this.materialize(id, previous) : null;
      if (!previous && (await this.optional(this.projection(id))) !== null)
        fail(
          "USER_PROFILE_EXTERNAL_CHANGED",
          "该档案已有配置文件，请先刷新配置"
        );
      if (previous?.document?.lastUsedAt)
        profile.lastUsedAt = previous.document.lastUsedAt;
      const record: ProfileRecord = {
        revision: (previous?.revision ?? 0) + 1,
        document: profile,
        projection: await pendingProjection(
          this.safe(this.projection(id)),
          before,
          profile
        ),
      };
      Object.defineProperty(state.profiles, id, {
        value: record,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      const receipt = this.receipt(state, id);
      await this.accept(state, command.operationId, fingerprint, receipt);
      await this.materialize(id, record).catch((error) =>
        this.logger.warn("用户档案已保存，配置文件同步待重试", { id, error })
      );
      return receipt;
    });
  }
  async markUsed(command: {
    id: string;
    operationId: string;
  }): Promise<UserProfileReceipt> {
    identity(command.id);
    identity(command.operationId);
    const fingerprint = hash(stableJson(["markUsed", command.id]));
    return this.transaction(async (state) => {
      const replay = this.usageReceipts.get(command.operationId);
      if (replay) {
        if (replay.fingerprint !== fingerprint)
          fail(
            "USER_PROFILE_OPERATION_REUSED",
            "用户档案操作标识重复，请重新提交"
          );
        return clone(replay.receipt);
      }
      const record = own(state.profiles, command.id);
      if (!record?.document)
        return fail("USER_PROFILE_NOT_FOUND", "用户档案已删除，请重新选择");
      const before = await this.materialize(command.id, record);
      record.document.lastUsedAt = new Date().toISOString();
      record.projection = await pendingProjection(
        this.safe(this.projection(command.id)),
        before,
        record.document
      );
      const receipt = this.receipt(state, command.id);
      await this.commit(state);
      this.usageReceipts.set(command.operationId, {
        fingerprint,
        receipt: clone(receipt),
      });
      if (this.usageReceipts.size > 64)
        this.usageReceipts.delete(this.usageReceipts.keys().next().value!);
      try {
        this.onChanged?.();
      } catch {
        /* Accepted usage remains durable. */
      }
      await this.materialize(command.id, record).catch((error) =>
        this.logger.warn("档案使用时间已保存，配置文件同步待重试", {
          id: command.id,
          error,
        })
      );
      return receipt;
    });
  }
  async delete(
    command: UserProfileIdentityCommand
  ): Promise<UserProfileReceipt> {
    identity(command.operationId);
    identity(command.id);
    revision(command.expectedRevision);
    const fingerprint = hash(
      stableJson(["delete", command.id, command.expectedRevision])
    );
    return this.transaction(async (state) => {
      const replay = this.replay(state, command.operationId, fingerprint);
      if (replay) return replay;
      const record = own(state.profiles, command.id);
      this.compare(record, command.expectedRevision);
      if (!record) return fail("USER_PROFILE_NOT_FOUND", "用户档案已删除");
      record.revision++;
      record.document = null;
      if (state.globalProfileId === command.id) {
        state.globalProfileId = null;
        state.settingsRevision++;
      }
      const receipt = this.receipt(state, command.id, true);
      await this.accept(state, command.operationId, fingerprint, receipt);
      return receipt;
    });
  }
  async selectGlobal(
    command: UserProfileSelectionCommand
  ): Promise<UserProfileReceipt> {
    identity(command.operationId);
    revision(command.expectedRevision);
    if (command.globalProfileId !== null) identity(command.globalProfileId);
    const fingerprint = hash(
      stableJson(["select", command.globalProfileId, command.expectedRevision])
    );
    return this.transaction(async (state) => {
      const replay = this.replay(state, command.operationId, fingerprint);
      if (replay) return replay;
      if (state.settingsRevision !== command.expectedRevision)
        fail(
          "USER_PROFILE_SETTINGS_CONFLICT",
          "全局档案已在其他窗口切换，请重新加载后选择"
        );
      if (
        command.globalProfileId &&
        !own(state.profiles, command.globalProfileId)?.document
      )
        fail("USER_PROFILE_NOT_FOUND", "用户档案已删除，请重新选择");
      state.globalProfileId = command.globalProfileId;
      state.settingsRevision++;
      const receipt = this.receipt(state, null);
      await this.accept(state, command.operationId, fingerprint, receipt);
      return receipt;
    });
  }
  async previewFile(id: string) {
    identity(id);
    return this.transaction(async (state) => {
      const record = own(state.profiles, id);
      if (!record?.document)
        return fail("USER_PROFILE_NOT_FOUND", "用户档案已删除");
      const raw = await this.optional(this.projection(id));
      if (raw === null)
        return fail(
          "USER_PROFILE_FILE_MISSING",
          "找不到档案文件，请检查文件位置"
        );
      const profile = await this.normalize(raw, id, true);
      return {
        document: { ...profile, repositoryRevision: record.revision },
        fileHash: hash(raw),
      };
    });
  }
  async refreshFile(
    command: UserProfileRepositoryRpc["userProfiles.refreshFile"]["params"]
  ) {
    identity(command.operationId);
    identity(command.id);
    revision(command.expectedRevision, true);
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
    return this.transaction(async (state) => {
      const replay = this.replay(state, command.operationId, fingerprint);
      const previous = own(state.profiles, command.id);
      if (replay)
        return {
          receipt: replay,
          profile:
            previous?.revision === replay.revision
              ? this.snapshot(previous)
              : null,
        };
      const repairing = state.issues.some((issue) => issue.id === command.id);
      if (!repairing) this.compare(previous, command.expectedRevision);
      else if (previous?.revision !== command.expectedRevision)
        fail("USER_PROFILE_REVISION_CONFLICT", "用户档案已更新，请重新加载");
      const raw = await this.optional(this.projection(command.id));
      if (raw === null)
        fail(
          "USER_PROFILE_FILE_MISSING",
          "档案文件暂时不可读，请检查文件位置后重试"
        );
      if (
        command.expectedFileHash !== undefined &&
        hash(raw) !== command.expectedFileHash
      )
        fail(
          "USER_PROFILE_EXTERNAL_CHANGED",
          "文件再次发生变化，请核对最新内容"
        );
      const profile = await this.normalize(raw, command.id);
      const record: ProfileRecord = {
        revision: (previous?.revision ?? 0) + 1,
        document: profile,
        projection: importedProjection(raw),
      };
      Object.defineProperty(state.profiles, command.id, {
        value: record,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      state.issues = state.issues.filter((issue) => issue.id !== command.id);
      const receipt = this.receipt(state, command.id);
      await this.accept(state, command.operationId, fingerprint, receipt);
      return { receipt, profile: this.snapshot(record) };
    });
  }
  async close() {
    this.stopping = true;
    await Promise.allSettled(this.pending);
    this.usageReceipts.clear();
  }
}
