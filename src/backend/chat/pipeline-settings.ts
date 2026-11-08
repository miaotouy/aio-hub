// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { lock } from "proper-lockfile";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { getBuiltinContextProcessorCatalogue } from "../../tools/llm-chat/core/pipeline/processor-catalogue";
import { assertJson } from "../tools/types";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  ChatPipelineSettings,
  ChatPipelineSettingsSave,
  ChatPipelineSettingsSnapshot,
} from "../../shared/runtime/chat-pipeline-settings";
import type { ContextProcessorDescriptor } from "../../tools/llm-chat/types/pipeline";
const FILE = "llm-chat/pipeline-settings.json",
  META = "__pipelineBackend";
const queues = new Map<string, Promise<unknown>>();
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const revision = (v: unknown): v is string =>
  typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export class ChatPipelineSettingsError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
function fail(code: string, message: string): never {
  throw new ChatPipelineSettingsError(code, message);
}
interface State {
  version: 1;
  operations: Array<{ id: string; fingerprint: string; revision: string }>;
}
function ids(v: unknown): string[] {
  if (
    !Array.isArray(v) ||
    v.length > 512 ||
    v.some(
      (id) =>
        typeof id !== "string" ||
        !id ||
        id.length > 160 ||
        /[\x00-\x1f]/.test(id)
    ) ||
    new Set(v).size !== v.length
  )
    fail("PIPELINE_SETTINGS_INVALID", "上下文处理器列表无效，请重新加载配置");
  return v;
}
/** Saved configuration is shared by editors and every new backend execution scope. */
export class ChatPipelineSettingsRepository {
  private closing = false;
  private pending = new Set<Promise<unknown>>();
  constructor(
    private root: string,
    private changed?: () => void,
    private extensions: () => ContextProcessorDescriptor[] = () => []
  ) {}
  private async document(signal?: AbortSignal) {
    signal?.throwIfAborted();
    let raw: string | null = null;
    try {
      const filename = await applicationPath(this.root, FILE);
      const handle = await fs.open(filename, "r");
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > 1024 * 1024)
          fail("PIPELINE_SETTINGS_INVALID", "上下文管道配置过大，请检查原文件");
        const bytes = Buffer.alloc(stat.size + 1);
        let size = 0;
        while (size < bytes.length) {
          signal?.throwIfAborted();
          const read = await handle.read(
            bytes,
            size,
            bytes.length - size,
            null
          );
          if (!read.bytesRead) break;
          size += read.bytesRead;
        }
        if (size > stat.size)
          fail(
            "PIPELINE_SETTINGS_CONFLICT",
            "上下文管道配置读取期间变化，请重新加载"
          );
        raw = new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(0, size)
        );
      } finally {
        await handle.close();
      }
      await applicationPath(this.root, FILE);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    signal?.throwIfAborted();
    let value: unknown;
    try {
      value = raw === null ? {} : JSON.parse(raw.replace(/^\uFEFF/, ""));
    } catch {
      fail(
        "PIPELINE_SETTINGS_INVALID",
        "上下文管道配置格式无效，原文件已保留，请修复后重试"
      );
    }
    if (!object(value))
      fail(
        "PIPELINE_SETTINGS_INVALID",
        "上下文管道配置格式无效，原文件已保留，请修复后重试"
      );
    for (const key of ["enabledProcessorIds", "orderedProcessorIds"])
      if (value[key] !== undefined) ids(value[key]);
    return { raw, value };
  }
  private state(value: Record<string, unknown>): State {
    const state = value[META];
    if (state === undefined) return { version: 1, operations: [] };
    if (
      !object(state) ||
      state.version !== 1 ||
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
      fail(
        "PIPELINE_SETTINGS_INVALID",
        "上下文管道的保存记录损坏，原文件已保留，请修复后重试"
      );
    return structuredClone(state) as unknown as State;
  }
  private catalogue() {
    return [...getBuiltinContextProcessorCatalogue(), ...this.extensions()]
      .map((p) => structuredClone(p))
      .sort((a, b) => a.priority - b.priority);
  }
  private revision(value: Record<string, unknown>) {
    return hash([
      value.enabledProcessorIds ?? null,
      value.orderedProcessorIds ?? null,
      value[META] !== undefined,
      this.catalogue(),
    ]);
  }
  private snapshot(
    value: Record<string, unknown>
  ): ChatPipelineSettingsSnapshot {
    this.state(value);
    const processors = this.catalogue();
    const known = new Set(processors.map((p) => p.id));
    const defaults = {
      enabledProcessorIds: processors
        .filter((p) => p.defaultEnabled !== false)
        .map((p) => p.id),
      orderedProcessorIds: processors.map((p) => p.id),
    };
    const saved = (value.enabledProcessorIds as string[] | undefined)?.filter(
      (id) => known.has(id)
    );
    // Legacy editors treated empty selections as defaults; backend-authored files preserve explicit empty selections.
    const enabled =
      (value[META] !== undefined && saved !== undefined) || saved?.length
        ? saved!
        : defaults.enabledProcessorIds;
    const ordered = value.orderedProcessorIds as string[] | undefined;
    const orderedIds = [
      ...new Set([
        ...(ordered ?? []).filter((id) => known.has(id)),
        ...defaults.orderedProcessorIds,
      ]),
    ];
    const settings = {
      enabledProcessorIds: [
        ...new Set([
          ...enabled,
          ...processors.filter((p) => p.isCore).map((p) => p.id),
        ]),
      ],
      orderedProcessorIds: orderedIds,
    };
    return {
      processors: orderedIds.map((id, index) => ({
        ...processors.find((p) => p.id === id)!,
        priority: (index + 1) * 100,
      })),
      settings,
      defaults,
      revision: this.revision(value),
    };
  }
  async read(signal?: AbortSignal) {
    if (this.closing)
      fail("PIPELINE_SETTINGS_STOPPED", "上下文配置服务正在退出");
    return this.snapshot((await this.document(signal)).value);
  }
  async save(value: unknown) {
    if (this.closing)
      return Promise.reject(
        new ChatPipelineSettingsError(
          "PIPELINE_SETTINGS_STOPPED",
          "上下文配置服务正在退出"
        )
      );
    assertJson(value);
    const command = structuredClone(
      value
    ) as unknown as ChatPipelineSettingsSave;
    if (
      !object(command) ||
      Object.keys(command).some(
        (k) => !["operationId", "expectedRevision", "settings"].includes(k)
      ) ||
      !isEntityId(command.operationId) ||
      !revision(command.expectedRevision) ||
      !object(command.settings) ||
      Object.keys(command.settings).some(
        (k) => !["enabledProcessorIds", "orderedProcessorIds"].includes(k)
      )
    )
      fail("PIPELINE_SETTINGS_INVALID", "请完整加载上下文管道配置后保存");
    ids(command.settings.enabledProcessorIds);
    ids(command.settings.orderedProcessorIds);
    const key =
      process.platform === "win32"
        ? path.resolve(this.root).toLowerCase()
        : path.resolve(this.root);
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(await applicationPath(this.root, "llm-chat"), {
          recursive: true,
        });
        const lockfilePath = await applicationPath(
          this.root,
          "llm-chat/pipeline-settings.lock"
        );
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
              "PIPELINE_SETTINGS_LOCK_LOST",
              "上下文配置保存锁已失效，请重新加载后重试"
            );
          await applicationPath(this.root, FILE);
          await applicationPath(this.root, "llm-chat/pipeline-settings.lock");
        };
        try {
          await check();
          const { raw, value } = await this.document(),
            before = this.snapshot(value),
            state = this.state(value);
          const fingerprint = hash([
            command.expectedRevision,
            command.settings.enabledProcessorIds,
            command.settings.orderedProcessorIds,
          ]);
          const prior = state.operations.find(
            (op) => op.id === command.operationId
          );
          if (prior) {
            if (prior.fingerprint !== fingerprint)
              fail(
                "PIPELINE_SETTINGS_OPERATION_CONFLICT",
                "此保存操作已用于其他内容，请重新加载后保存"
              );
            return { revision: prior.revision };
          }
          const known = new Set(before.processors.map((p) => p.id));
          if (
            [
              ...command.settings.enabledProcessorIds,
              ...command.settings.orderedProcessorIds,
            ].some((id) => !known.has(id)) ||
            command.settings.orderedProcessorIds.length !== known.size ||
            before.processors.some(
              (p) =>
                p.isCore && !command.settings.enabledProcessorIds.includes(p.id)
            )
          )
            fail(
              "PIPELINE_SETTINGS_INVALID",
              "处理器目录已变化，请重新加载后保存"
            );
          if (before.revision !== command.expectedRevision)
            fail(
              "PIPELINE_SETTINGS_CONFLICT",
              "上下文管道已在其他窗口更新，请保留当前编辑并重新加载"
            );
          // Preserve unavailable plugin bindings until their backend owner is registered.
          const unknown = (field: keyof ChatPipelineSettings) =>
            ((value[field] as string[] | undefined) ?? []).filter(
              (id) => !known.has(id)
            );
          const next = {
            ...value,
            version: value.version ?? "1.0.0",
            enabledProcessorIds: [
              ...command.settings.enabledProcessorIds,
              ...unknown("enabledProcessorIds"),
            ],
            orderedProcessorIds: [
              ...command.settings.orderedProcessorIds,
              ...unknown("orderedProcessorIds"),
            ],
            [META]: state,
          };
          const result = { revision: this.revision(next) };
          state.operations.push({
            id: command.operationId,
            fingerprint,
            ...result,
          });
          state.operations = state.operations.slice(-128);
          const text = JSON.stringify(next, null, 2);
          if (Buffer.byteLength(text) > 1024 * 1024)
            fail(
              "PIPELINE_SETTINGS_INVALID",
              "上下文管道配置过大，请精简后重试"
            );
          if ((await this.document()).raw !== raw)
            fail(
              "PIPELINE_SETTINGS_CONFLICT",
              "上下文管道配置已有外部更新，请保留当前编辑并重新加载"
            );
          if (raw !== null && value[META] === undefined)
            await writeAtomic(
              await applicationPath(
                this.root,
                `llm-chat/backups/pipeline-settings-${hash(raw)}.json`
              ),
              raw
            );
          await check();
          if (this.snapshot(value).revision !== before.revision)
            fail(
              "PIPELINE_SETTINGS_CONFLICT",
              "处理器目录已变化，请重新加载后保存"
            );
          await writeAtomic(await applicationPath(this.root, FILE), text);
          await applicationPath(this.root, FILE);
          try {
            this.changed?.();
          } catch {
            /* Observers cannot reject an accepted edit. */
          }
          return result;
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
  async shutdown() {
    this.closing = true;
    await Promise.allSettled(this.pending);
  }
}
