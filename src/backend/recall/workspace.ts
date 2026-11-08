// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { lock } from "proper-lockfile";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { DEFAULT_WORKSPACE_CONFIG } from "../../tools/recall/defaults";
import { withCurrentEmbeddingAssetGeneration } from "../../tools/recall/core/embeddingAssetGeneration";
import type { WorkspaceConfig } from "../../tools/recall/types/recall-collection";
import { mergeContextDefaults } from "../../shared/chat/settings";
import { stableJson } from "../../shared/runtime/json";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  RecallWorkspaceSave,
  RecallWorkspaceSnapshot,
} from "../../shared/runtime/recall-workspace";
import type { JsonValue } from "../../shared/runtime/tools";
import { assertJson } from "../tools/types";
const FILE = "knowledge/workspace.json",
  LOCK = "knowledge/workspace.lock",
  META = "__recallWorkspaceBackend",
  MAX_BYTES = 32 * 1024 * 1024;
const queues = new Map<string, Promise<unknown>>();
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const revision = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const hash = (value: unknown) =>
  createHash("sha256")
    .update(stableJson(value as JsonValue))
    .digest("hex");
export class RecallWorkspaceError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
function fail(code: string, message: string): never {
  throw new RecallWorkspaceError(code, message);
}
interface State {
  version: 1;
  generation: string;
  legacyCacheImported: true;
  operations: Array<{ id: string; fingerprint: string; revision: string }>;
}
function normalize(value: unknown): WorkspaceConfig {
  if (value !== undefined && !object(value))
    fail("RECALL_WORKSPACE_INVALID", "思绪集设置需要 JSON 对象，请检查原文件");
  let config: WorkspaceConfig;
  try {
    config = mergeContextDefaults(
      DEFAULT_WORKSPACE_CONFIG,
      value,
      "思绪集设置"
    ) as WorkspaceConfig;
  } catch {
    fail("RECALL_WORKSPACE_INVALID", "思绪集设置字段格式无效，请检查原文件");
  }
  for (const count of [
    config.cache.embeddingCacheMaxItems,
    config.cache.retrievalCacheMaxItems,
  ])
    if (
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > 100000
    )
      fail(
        "RECALL_WORKSPACE_INVALID",
        "缓存容量需为 1 至 100000 的整数，请检查设置"
      );
  for (const request of [
    config.embeddingRequestSettings,
    config.tagGeneration.requestSettings,
  ])
    if (!["fixed", "exponential"].includes(request.retryMode))
      fail("RECALL_WORKSPACE_INVALID", "请求重试模式无效，请重新选择");
  const clean = config as unknown as Record<string, unknown>;
  delete clean.defaultEngineId;
  for (const key of [
    "algorithm",
    "metric",
    "texture",
    "refractionIndex",
    "k1",
    "b",
    "limit",
    "minScore",
  ])
    delete (config.vectorIndex as unknown as Record<string, unknown>)[key];
  return config;
}
/** Owns only workspace configuration. Native Recall continues to own collections and vectors. */
export class RecallWorkspaceRepository {
  private closing = false;
  private pending = new Set<Promise<unknown>>();
  constructor(
    private root: string,
    private changed?: () => void
  ) {}
  private async document(relative = FILE, signal?: AbortSignal) {
    signal?.throwIfAborted();
    let raw: Buffer | null = null;
    try {
      const file = await fs.open(
        await applicationPath(this.root, relative),
        "r"
      );
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > MAX_BYTES)
          fail("RECALL_WORKSPACE_INVALID", "设置文件过大，请检查原文件");
        const bytes = Buffer.alloc(stat.size + 1);
        let size = 0;
        while (size < bytes.length) {
          signal?.throwIfAborted();
          const read = await file.read(bytes, size, bytes.length - size, null);
          if (!read.bytesRead) break;
          size += read.bytesRead;
        }
        if (size > stat.size)
          fail(
            "RECALL_WORKSPACE_CONFLICT",
            "设置在读取期间发生变化，请重新加载"
          );
        raw = bytes.subarray(0, size);
      } finally {
        await file.close();
      }
      await applicationPath(this.root, relative);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    signal?.throwIfAborted();
    let value: unknown;
    try {
      value =
        raw === null
          ? {}
          : JSON.parse(
              new TextDecoder("utf-8", { fatal: true })
                .decode(raw)
                .replace(/^\uFEFF/, "")
            );
    } catch {
      fail(
        "RECALL_WORKSPACE_INVALID",
        "设置文件格式无效，原文件已保留，请修复后重新加载：" + relative
      );
    }
    if (!object(value))
      fail(
        "RECALL_WORKSPACE_INVALID",
        "设置文件需要 JSON 对象，请检查原文件：" + relative
      );
    assertJson(value);
    return { raw, value };
  }
  private state(value: Record<string, unknown>): State | undefined {
    const state = value[META];
    if (state === undefined) return;
    if (
      !object(state) ||
      state.version !== 1 ||
      !isEntityId(state.generation) ||
      state.legacyCacheImported !== true ||
      !Array.isArray(state.operations) ||
      state.operations.length > 128 ||
      state.operations.some(
        (op) =>
          !object(op) ||
          !isEntityId(op.id) ||
          !revision(op.fingerprint) ||
          !revision(op.revision)
      )
    )
      fail("RECALL_WORKSPACE_INVALID", "思绪集设置保存记录损坏，请检查原文件");
    return structuredClone(state) as unknown as State;
  }
  private snapshot(value: Record<string, unknown>): RecallWorkspaceSnapshot {
    const state = this.state(value);
    const { [META]: _state, ...content } = value;
    return {
      config: normalize(value.config),
      revision: hash([content, state?.generation ?? false]),
      ...(typeof value.lastActiveBaseId === "string"
        ? { legacy: { lastActiveBaseId: value.lastActiveBaseId } }
        : {}),
    };
  }
  private serial<T>(
    operation: (check: () => Promise<void>) => Promise<T>
  ): Promise<T> {
    if (this.closing)
      return Promise.reject(
        new RecallWorkspaceError(
          "RECALL_WORKSPACE_STOPPED",
          "思绪集设置服务正在退出"
        )
      );
    const key =
      process.platform === "win32"
        ? path.resolve(this.root).toLowerCase()
        : path.resolve(this.root);
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(await applicationPath(this.root, "knowledge"), {
          recursive: true,
        });
        const lockfilePath = await applicationPath(this.root, LOCK);
        let compromised: Error | undefined;
        const release = await lock(lockfilePath, {
          realpath: false,
          lockfilePath,
          stale: 30000,
          update: 5000,
          retries: { retries: 100, factor: 1, minTimeout: 25, maxTimeout: 25 },
          onCompromised: (error) => {
            compromised = error;
          },
        });
        const check = async () => {
          if (compromised)
            fail(
              "RECALL_WORKSPACE_LOCK_LOST",
              "思绪集设置保存锁已失效，请重新加载后重试"
            );
          await applicationPath(this.root, FILE);
          await applicationPath(this.root, LOCK);
        };
        try {
          await check();
          return await operation(check);
        } finally {
          await release().catch((error) => {
            if (!compromised) throw error;
          });
        }
      });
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
  private async backup(name: string, raw: Buffer) {
    await writeAtomic(
      await applicationPath(
        this.root,
        "knowledge/backups/" +
          name +
          "-" +
          createHash("sha256").update(raw).digest("hex") +
          ".json"
      ),
      raw,
      0o600
    );
  }
  private async publish(
    before: Awaited<ReturnType<RecallWorkspaceRepository["document"]>>,
    next: Record<string, unknown>,
    check: () => Promise<void>
  ) {
    const text = JSON.stringify(next, null, 2);
    if (Buffer.byteLength(text) > MAX_BYTES)
      fail("RECALL_WORKSPACE_INVALID", "思绪集设置过大，请精简后重试");
    const latest = await this.document();
    if (
      (before.raw === null) !== (latest.raw === null) ||
      (before.raw && !before.raw.equals(latest.raw!))
    )
      fail(
        "RECALL_WORKSPACE_CONFLICT",
        "思绪集设置已有外部更新，请保留编辑并重新加载"
      );
    if (before.raw !== null && before.value[META] === undefined)
      await this.backup("workspace", before.raw);
    await check();
    await writeAtomic(await applicationPath(this.root, FILE), text, 0o600);
    try {
      this.changed?.();
    } catch {
      /* A committed save is independent of observers. */
    }
  }
  async read(signal?: AbortSignal): Promise<RecallWorkspaceSnapshot> {
    return this.serial(async (check) => {
      const before = await this.document(FILE, signal);
      if (this.state(before.value)) return this.snapshot(before.value);
      const config = normalize(before.value.config);
      const original =
        object(before.value.config) && object(before.value.config.cache)
          ? before.value.config.cache
          : {};
      if (
        ["embeddingCacheMaxItems", "retrievalCacheMaxItems"].some(
          (key) => original[key] === undefined
        )
      ) {
        const legacy = await this.document(
          "llm-chat/chat-settings.json",
          signal
        );
        const cache = object(legacy.value.knowledgeBase)
          ? legacy.value.knowledgeBase
          : {};
        let imported = false;
        for (const key of [
          "embeddingCacheMaxItems",
          "retrievalCacheMaxItems",
        ] as const) {
          if (original[key] !== undefined || cache[key] === undefined) continue;
          const count = cache[key];
          if (
            typeof count !== "number" ||
            !Number.isSafeInteger(count) ||
            count < 1 ||
            count > 100000
          )
            fail(
              "RECALL_WORKSPACE_INVALID",
              "旧聊天缓存容量无效，请检查聊天设置原文件"
            );
          config.cache[key] = count;
          imported = true;
        }
        if (imported && legacy.raw)
          await this.backup("chat-settings", legacy.raw);
      }
      const next = {
        ...before.value,
        version: before.value.version ?? "2.0.0",
        config: withCurrentEmbeddingAssetGeneration(config).config,
        [META]: {
          version: 1,
          generation: randomUUID(),
          legacyCacheImported: true,
          operations: [],
        },
      };
      signal?.throwIfAborted();
      await this.publish(before, next, check);
      return this.snapshot(next);
    });
  }
  async save(input: unknown) {
    assertJson(input);
    if (
      !object(input) ||
      Object.keys(input).some(
        (key) => !["operationId", "expectedRevision", "config"].includes(key)
      ) ||
      !isEntityId(input.operationId) ||
      !revision(input.expectedRevision) ||
      !object(input.config)
    )
      fail("RECALL_WORKSPACE_INVALID", "请完整加载思绪集设置后保存");
    const command = structuredClone(input) as unknown as RecallWorkspaceSave;
    const config = normalize(command.config);
    return this.serial(async (check) => {
      const before = await this.document(),
        state = this.state(before.value);
      if (!state)
        fail("RECALL_WORKSPACE_CONFLICT", "思绪集设置已改变，请重新加载后保存");
      const fingerprint = hash([command.expectedRevision, command.config]);
      const prior = state.operations.find(
        (op) => op.id === command.operationId
      );
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          fail(
            "RECALL_WORKSPACE_OPERATION_CONFLICT",
            "此保存操作已用于其他内容，请重新加载后保存"
          );
        return { revision: prior.revision };
      }
      const current = this.snapshot(before.value);
      if (current.revision !== command.expectedRevision)
        fail(
          "RECALL_WORKSPACE_CONFLICT",
          "思绪集设置已在其他窗口更新，当前编辑已保留，请重新加载后保存"
        );
      const nextConfig = normalize(
        mergeContextDefaults(current.config, config, "思绪集设置")
      );
      // Asset identity belongs to the saved model, never to a stale editor projection.
      if (current.config.embeddingAssetGeneration)
        nextConfig.embeddingAssetGeneration =
          current.config.embeddingAssetGeneration;
      else delete nextConfig.embeddingAssetGeneration;
      const modelChanged =
        (nextConfig.defaultEmbeddingModel?.trim() ?? "") !==
        (current.config.defaultEmbeddingModel?.trim() ?? "");
      const normalized = withCurrentEmbeddingAssetGeneration(
        nextConfig,
        modelChanged
      ).config;
      state.generation = randomUUID();
      const next = { ...before.value, config: normalized, [META]: state };
      const result = { revision: this.snapshot(next).revision };
      state.operations.push({
        id: command.operationId,
        fingerprint,
        ...result,
      });
      state.operations = state.operations.slice(-128);
      await this.publish(before, next, check);
      return result;
    });
  }
  async shutdown() {
    this.closing = true;
    await Promise.allSettled(this.pending);
  }
}
