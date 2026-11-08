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
import { normalizeChatSettings } from "../../shared/chat/settings";
import { stableJson } from "../../shared/runtime/json";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  ChatSettingsSave,
  ChatSettingsSnapshot,
} from "../../shared/runtime/chat-settings";
import type { JsonValue } from "../../shared/runtime/tools";
import { assertJson } from "../tools/types";
const FILE = "llm-chat/chat-settings.json",
  META = "__chatSettingsBackend",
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
export class ChatSettingsError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
function fail(code: string, message: string): never {
  throw new ChatSettingsError(code, message);
}
interface State {
  version: 1;
  generation?: string;
  operations: Array<{ id: string; fingerprint: string; revision: string }>;
}
/** The same saved configuration feeds editors and new execution scopes. */
export class ChatSettingsRepository {
  private closing = false;
  private pending = new Set<Promise<unknown>>();
  constructor(
    private root: string,
    private changed?: () => void
  ) {}
  private async document(signal?: AbortSignal) {
    signal?.throwIfAborted();
    let raw: Buffer | null = null;
    try {
      const target = await applicationPath(this.root, FILE);
      const file = await fs.open(target, "r");
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > MAX_BYTES)
          fail("CHAT_SETTINGS_INVALID", "聊天设置文件过大，请检查原文件");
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
            "CHAT_SETTINGS_CONFLICT",
            "聊天设置在读取期间发生变化，请重新加载"
          );
        raw = bytes.subarray(0, size);
      } finally {
        await file.close();
      }
      await applicationPath(this.root, FILE);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    signal?.throwIfAborted();
    let value: unknown;
    try {
      value =
        raw === null
          ? {}
          : JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    } catch {
      fail(
        "CHAT_SETTINGS_INVALID",
        "聊天设置格式无效，原文件已保留，请修复后重新加载"
      );
    }
    if (!object(value))
      fail("CHAT_SETTINGS_INVALID", "聊天设置需要 JSON 对象，请检查原文件");
    assertJson(value);
    try {
      normalizeChatSettings(value);
    } catch {
      fail(
        "CHAT_SETTINGS_INVALID",
        "聊天设置字段格式无效，原文件已保留，请修复后重新加载"
      );
    }
    return { raw, value };
  }
  private state(value: Record<string, unknown>): State {
    const state = value[META];
    if (state === undefined) return { version: 1, operations: [] };
    if (
      !object(state) ||
      state.version !== 1 ||
      (state.generation !== undefined && !isEntityId(state.generation)) ||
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
      fail("CHAT_SETTINGS_INVALID", "聊天设置保存记录损坏，请检查原文件");
    return structuredClone(state) as unknown as State;
  }
  private snapshot(value: Record<string, unknown>): ChatSettingsSnapshot {
    this.state(value);
    const { [META]: state, ...content } = value;
    return {
      settings: normalizeChatSettings(value),
      revision: hash([
        content,
        object(state) ? (state.generation ?? true) : false,
      ]),
      ...(state === undefined
        ? {
            legacy:
              object(value.uiPreferences) &&
              object(value.uiPreferences.inputToolbar)
                ? {
                    inputToolbar: value.uiPreferences
                      .inputToolbar as unknown as NonNullable<
                      ChatSettingsSnapshot["legacy"]
                    >["inputToolbar"],
                  }
                : {},
          }
        : {}),
    };
  }
  async read(signal?: AbortSignal) {
    if (this.closing) fail("CHAT_SETTINGS_STOPPED", "聊天设置服务正在退出");
    return this.snapshot((await this.document(signal)).value);
  }
  async save(value: unknown) {
    if (this.closing) fail("CHAT_SETTINGS_STOPPED", "聊天设置服务正在退出");
    assertJson(value);
    if (
      !object(value) ||
      Object.keys(value).some(
        (key) => !["operationId", "expectedRevision", "settings"].includes(key)
      ) ||
      !isEntityId(value.operationId) ||
      !revision(value.expectedRevision) ||
      !object(value.settings)
    )
      fail("CHAT_SETTINGS_INVALID", "请完整加载聊天设置后保存");
    const command = structuredClone(value) as unknown as ChatSettingsSave;
    let normalized;
    try {
      normalized = normalizeChatSettings(command.settings);
    } catch {
      fail("CHAT_SETTINGS_INVALID", "聊天设置字段格式无效，请检查输入");
    }
    if (
      Object.keys(command.settings).some(
        (key) => !Object.prototype.hasOwnProperty.call(normalized, key)
      )
    )
      fail("CHAT_SETTINGS_INVALID", "聊天设置包含未知字段，请重新加载");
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
          "llm-chat/chat-settings.lock"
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
              "CHAT_SETTINGS_LOCK_LOST",
              "聊天设置保存锁已失效，请重新加载后重试"
            );
          await applicationPath(this.root, FILE);
          await applicationPath(this.root, "llm-chat/chat-settings.lock");
        };
        try {
          await check();
          const { raw, value } = await this.document();
          const before = this.snapshot(value),
            state = this.state(value);
          const fingerprint = hash([
            command.expectedRevision,
            command.settings,
          ]);
          const prior = state.operations.find(
            (op) => op.id === command.operationId
          );
          if (prior) {
            if (prior.fingerprint !== fingerprint)
              fail(
                "CHAT_SETTINGS_OPERATION_CONFLICT",
                "此保存操作已用于其他内容，请重新加载后保存"
              );
            return { revision: prior.revision };
          }
          if (before.revision !== command.expectedRevision)
            fail(
              "CHAT_SETTINGS_CONFLICT",
              "聊天设置已在其他窗口更新，当前编辑已保留，请重新加载后保存"
            );
          state.generation = randomUUID();
          const next = {
            ...value,
            ...normalized,
            version: value.version ?? "1.1.0",
            [META]: state,
          };
          const result = { revision: this.snapshot(next).revision };
          state.operations.push({
            id: command.operationId,
            fingerprint,
            ...result,
          });
          state.operations = state.operations.slice(-128);
          const text = JSON.stringify(next, null, 2);
          if (Buffer.byteLength(text) > MAX_BYTES)
            fail("CHAT_SETTINGS_INVALID", "聊天设置过大，请精简后重试");
          const latest = await this.document();
          if (
            (raw === null) !== (latest.raw === null) ||
            (raw && !raw.equals(latest.raw!))
          )
            fail(
              "CHAT_SETTINGS_CONFLICT",
              "聊天设置已有外部更新，请保留当前编辑并重新加载"
            );
          if (raw !== null && value[META] === undefined)
            await writeAtomic(
              await applicationPath(
                this.root,
                `llm-chat/backups/chat-settings-${createHash("sha256").update(raw).digest("hex")}.json`
              ),
              raw,
              0o600
            );
          await check();
          await writeAtomic(
            await applicationPath(this.root, FILE),
            text,
            0o600
          );
          try {
            this.changed?.();
          } catch {
            /* Observers cannot reject accepted edits. */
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
