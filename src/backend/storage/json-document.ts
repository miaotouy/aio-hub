// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  applicationPath,
  writeAtomic,
} from "../../background-runtime/host/application-files";
import { isEntityId } from "../../shared/runtime/entity-id";
import { assertJson, ToolRuntimeError } from "../tools/types";
export const dataObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export const documentHash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
export const dataRevision = (v: unknown): v is string =>
  typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export class JsonDocumentError extends ToolRuntimeError {}
interface JsonDocumentOptions {
  root: string;
  file: string;
  code: string;
  label: string;
  limit?: number;
}
interface JsonTransactionOptions {
  verify?: () => void;
  publish?: (prepared?: { relative: string; content: string }) => Promise<void>;
  committed?: () => void;
  operation?: { id: string; fingerprint: string };
}
const queues = new Map<string, Promise<unknown>>();
/** Old private metadata is ignored on read and stripped by the next ordinary write. */
export function businessDocument(value: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !/^__.*Backend$/.test(key))
  );
}
/** One in-process file queue, exact-byte conflict detection and atomic publication. */
export class JsonDocumentFile {
  private closing = false;
  private pending = new Set<Promise<unknown>>();
  private receipts = new Map<
    string,
    { fingerprint: string; result: unknown }
  >();
  private target: string;
  private limit: number;
  constructor(private options: JsonDocumentOptions) {
    this.target = applicationPath(options.root, options.file);
    this.limit = options.limit ?? 4 * 1024 ** 2;
  }
  fail(suffix: string, message: string): never {
    throw new JsonDocumentError(this.options.code + "_" + suffix, message);
  }
  private async bytes(): Promise<Buffer | null> {
    let handle;
    try {
      handle = await fs.open(this.target, "r");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > this.limit)
        this.fail(
          "INVALID",
          this.options.label + "文件过大或格式无效，请检查原文件"
        );
      const bytes = Buffer.alloc(stat.size);
      let size = 0;
      while (size < bytes.length) {
        const { bytesRead } = await handle.read(
          bytes,
          size,
          bytes.length - size,
          null
        );
        if (!bytesRead) break;
        size += bytesRead;
      }
      const extra = await handle.read(Buffer.alloc(1), 0, 1, null);
      const after = await handle.stat();
      if (
        size !== stat.size ||
        extra.bytesRead ||
        after.size !== stat.size ||
        after.mtimeMs !== stat.mtimeMs ||
        after.ctimeMs !== stat.ctimeMs
      )
        this.fail(
          "CONFLICT",
          this.options.label + "已有外部更新，请保留草稿并重新加载"
        );

      return bytes;
    } finally {
      await handle.close();
    }
  }
  private async document(): Promise<{
    raw: Buffer | null;
    value: Record<string, unknown>;
  }> {
    const raw = await this.bytes();
    if (raw === null) return { raw: null, value: {} };
    let value: unknown;
    try {
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true })
          .decode(raw)
          .replace(/^\uFEFF/, "")
      );
    } catch {
      return this.fail(
        "INVALID",
        this.options.label + "文件损坏，原文件已保留，请修复后重新加载"
      );
    }
    if (!dataObject(value))
      this.fail("INVALID", this.options.label + "需要 JSON 对象，请检查原文件");
    return { raw, value: businessDocument(value) };
  }
  assertOpen() {
    if (this.closing) this.fail("STOPPED", this.options.label + "服务正在退出");
  }
  read() {
    return this.serial(() => this.document());
  }
  transact<T>(
    action: (
      value: Record<string, unknown>,
      raw: Buffer | null
    ) =>
      | Promise<{ result: T; next?: Record<string, unknown> }>
      | { result: T; next?: Record<string, unknown> },
    options: JsonTransactionOptions = {}
  ): Promise<T> {
    return this.serial(async () => {
      const operation = options.operation;
      const prior = operation && this.receipts.get(operation.id);
      if (prior) {
        if (prior.fingerprint !== operation!.fingerprint)
          this.fail(
            "OPERATION_CONFLICT",
            "该操作已用于其他内容，请重新加载后重试"
          );
        return structuredClone(prior.result) as T;
      }
      const before = await this.document();
      const { result, next } = await action(before.value, before.raw);
      if (next !== undefined || options.publish) {
        const content =
          next === undefined
            ? undefined
            : JSON.stringify(businessDocument(next), null, 2);
        if (content !== undefined && Buffer.byteLength(content) > this.limit)
          this.fail("INVALID", this.options.label + "过大，请精简后重试");
        const current = await this.bytes().catch((error) => {
          if (
            error instanceof JsonDocumentError &&
            error.code === this.options.code + "_INVALID"
          )
            this.fail(
              "CONFLICT",
              this.options.label + "已有外部更新，请保留草稿并重新加载"
            );
          throw error;
        });
        if (
          before.raw === null ? current !== null : !current?.equals(before.raw)
        )
          this.fail(
            "CONFLICT",
            this.options.label + "已有外部更新，请保留草稿并重新加载"
          );
        options.verify?.();
        if (options.publish)
          await options.publish(
            content === undefined
              ? undefined
              : { relative: this.options.file, content }
          );
        else await writeAtomic(this.target, content!, 0o600);
      }
      if (operation) {
        this.receipts.set(operation.id, {
          fingerprint: operation.fingerprint,
          result: structuredClone(result),
        });
        if (this.receipts.size > 64)
          this.receipts.delete(this.receipts.keys().next().value!);
      }
      if (next !== undefined) this.publish(options.committed);
      return result;
    });
  }
  /** The archive already owns this file queue; validation is read-only and unqueued. */
  async validateArchive(
    paths: readonly string[] | undefined,
    validate: (value: Record<string, unknown>) => unknown
  ) {
    if (
      paths &&
      !paths.some((p) => p.toLowerCase() === this.options.file.toLowerCase())
    )
      return;
    await validate((await this.document()).value);
  }
  archiveScope<T>(
    action: () => Promise<T>,
    restoring: boolean,
    changed?: () => void
  ) {
    return this.serial(async () => {
      try {
        return await action();
      } finally {
        if (restoring) {
          this.receipts.clear();
          this.publish(changed);
        }
      }
    });
  }
  private publish(changed?: () => void) {
    try {
      changed?.();
    } catch {
      /* Publishing never revokes an accepted write. */
    }
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    if (this.closing)
      return Promise.reject(
        new JsonDocumentError(
          this.options.code + "_STOPPED",
          this.options.label + "服务正在退出"
        )
      );
    const target = path.resolve(this.target);
    const key = process.platform === "win32" ? target.toLowerCase() : target;
    const task = (queues.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(action);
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
    this.receipts.clear();
  }
}
/** Domain repositories supply normalization; file IO, CAS and bounded retry receipts are shared. */
export class JsonSettingsRepository<Config extends object> {
  protected file: JsonDocumentFile;
  constructor(
    private settings: JsonDocumentOptions & {
      normalize: (value: unknown, full?: boolean) => Config;
      merge?: (
        value: Record<string, unknown>,
        config: Config
      ) => Record<string, unknown>;
      changed?: () => void;
    }
  ) {
    this.file = new JsonDocumentFile(settings);
  }
  private config(value: unknown, full = false) {
    try {
      return this.settings.normalize(value, full);
    } catch {
      return this.file.fail(
        "INVALID",
        this.settings.label + "字段无效，请检查后重试"
      );
    }
  }
  private snapshot(value: Record<string, unknown>) {
    const config = this.config(value);
    return { config, revision: documentHash(config) };
  }
  async read(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { value } = await this.file.read();
    signal?.throwIfAborted();
    return this.snapshot(value);
  }
  async save(input: unknown) {
    this.file.assertOpen();
    assertJson(input);
    if (
      !dataObject(input) ||
      Object.keys(input).some(
        (k) => !["operationId", "expectedRevision", "config"].includes(k)
      ) ||
      !isEntityId(input.operationId) ||
      !dataRevision(input.expectedRevision)
    )
      this.file.fail("INVALID", "请完整加载" + this.settings.label + "后保存");
    const config = this.config(input.config, true);
    const expectedRevision = input.expectedRevision;
    return this.file.transact(
      (value) => {
        if (this.snapshot(value).revision !== expectedRevision)
          this.file.fail(
            "CONFLICT",
            this.settings.label + "已在其他窗口更新，请保留当前编辑并重新加载"
          );
        const next = this.settings.merge?.(value, config) ?? {
          ...value,
          ...config,
          version: value.version ?? "1.0.0",
        };
        return { result: { revision: this.snapshot(next).revision }, next };
      },
      {
        committed: this.settings.changed,
        operation: {
          id: input.operationId,
          fingerprint: documentHash([expectedRevision, config]),
        },
      }
    );
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean) {
    return this.file.archiveScope(action, restoring, this.settings.changed);
  }
  validateArchive(paths?: readonly string[]) {
    return this.file.validateArchive(paths, (value) => this.snapshot(value));
  }
  shutdown() {
    return this.file.shutdown();
  }
}
