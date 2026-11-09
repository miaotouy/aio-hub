// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ChannelTaskMetadata,
  ChannelTaskRef,
} from "./channel-task-protocol";

export interface ChannelTaskRecordFile {
  version: 1;
  records: ChannelTaskMetadata[];
}
export interface ChannelTaskRecordStorage {
  read(): Promise<unknown>;
  write(file: ChannelTaskRecordFile): Promise<void>;
}
const statuses = [
  "preparing",
  "running",
  "interrupted",
  "succeeded",
  "failed",
  "cancelled",
];
const running = (value: ChannelTaskMetadata) =>
  ["preparing", "running"].includes(value.status);
const key = (ref: ChannelTaskRef) => ref.ownerId + "/" + ref.requestId;
const MAX_RECORDS = 256;
const RETENTION_MS = 7 * 24 * 60 * 60_000;
const invalid = () => new Error("请求记录格式无效");
/** Explicit projection: requests, credentials, streams, error details and result assets stay with their owners. */
function projection(value: unknown): ChannelTaskMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw invalid();
  const v = value as Record<string, unknown>;
  const text = (field: string, max: number, empty = false): string => {
    const value = v[field];
    if (
      typeof value !== "string" ||
      (!empty && !value) ||
      value.length > max ||
      /[\x00-\x1f]/.test(value)
    )
      throw invalid();
    return value;
  };
  const ownerId = text("ownerId", 36),
    requestId = text("requestId", 110);
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      ownerId
    ) ||
    !/^\d{13}:[a-zA-Z0-9_-]{16,96}$/.test(requestId) ||
    !statuses.includes(String(v.status)) ||
    !["chat", "embedding", "models"].includes(String(v.kind))
  )
    throw invalid();
  const time = (name: string): number => {
    const value = v[name];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      throw invalid();
    return value;
  };
  const result: ChannelTaskMetadata = {
    ownerId,
    requestId,
    kind: v.kind as ChannelTaskMetadata["kind"],
    profileId: text("profileId", 4096),
    modelId: text("modelId", 4096, true),
    status: v.status as ChannelTaskMetadata["status"],
    createdAt: time("createdAt"),
  };
  if (v.finishedAt !== undefined) {
    result.finishedAt = time("finishedAt");
    if (result.finishedAt < result.createdAt) throw invalid();
  }
  if (!running(result) && result.finishedAt === undefined) throw invalid();
  if (v.configurationRevision !== undefined)
    result.configurationRevision = text("configurationRevision", 512);
  return result;
}
function readRecords(file: unknown): Map<string, ChannelTaskMetadata> {
  if (file === undefined) return new Map();
  if (!file || typeof file !== "object" || Array.isArray(file)) throw invalid();
  const value = file as Record<string, unknown>;
  if (
    value.version !== 1 ||
    !Array.isArray(value.records) ||
    value.records.length > MAX_RECORDS
  )
    throw invalid();
  const loaded = new Map<string, ChannelTaskMetadata>();
  for (const input of value.records) {
    const metadata = projection(input);
    if (loaded.has(key(metadata))) throw invalid();
    loaded.set(key(metadata), metadata);
  }
  return loaded;
}
/** Application-owned metadata journal; each change becomes visible only after its atomic write succeeds. */
export class ChannelTaskRecords {
  private records = new Map<string, ChannelTaskMetadata>();
  private initializing?: Promise<void>;
  private tail: Promise<unknown> = Promise.resolve();
  private archiveBarrier?: Promise<void>;
  archiveScope<T>(action: () => Promise<T>, restoring: boolean): Promise<T> {
    const operation = this.tail
      .catch(() => {})
      .then(async () => {
        if (restoring) await this.initializing?.catch(() => {});
        else await this.ready();
        let release!: () => void;
        this.archiveBarrier = new Promise<void>((resolve) => {
          release = resolve;
        });
        try {
          return await action();
        } finally {
          if (restoring) {
            this.records = new Map();
            this.initializing = undefined;
          }
          this.archiveBarrier = undefined;
          release();
        }
      });
    this.tail = operation;
    void operation.catch(() => {});
    return operation;
  }
  async validateArchive(paths?: readonly string[]): Promise<void> {
    if (
      paths &&
      !paths.some(
        (path) => path.toLowerCase() === "llm-runtime/task-records.json"
      )
    )
      return;
    try {
      readRecords(await this.storage.read());
    } catch {
      throw invalid();
    }
  }
  constructor(
    private storage: ChannelTaskRecordStorage,
    private now = Date.now
  ) {}
  private retained(records: Map<string, ChannelTaskMetadata>) {
    const sorted = [...records.values()]
      .filter(
        (record) =>
          running(record) ||
          (record.finishedAt ?? record.createdAt) > this.now() - RETENTION_MS
      )
      .sort(
        (a, b) =>
          Number(running(b)) - Number(running(a)) ||
          (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt)
      );
    return new Map(
      sorted.slice(0, MAX_RECORDS).map((value) => [key(value), value])
    );
  }
  ready(): Promise<void> {
    if (this.archiveBarrier)
      return this.archiveBarrier.then(() => this.ready());
    return (this.initializing ??= (async () => {
      const loaded = readRecords(await this.storage.read());
      let changed = false;
      for (const metadata of loaded.values()) {
        if (running(metadata)) {
          metadata.status = "interrupted";
          metadata.finishedAt = Math.max(this.now(), metadata.createdAt);
          changed = true;
        }
      }
      const retained = this.retained(loaded);
      if (changed || retained.size !== loaded.size)
        await this.storage.write({
          version: 1,
          records: [...retained.values()],
        });
      this.records = retained;
    })().catch((error) => {
      this.initializing = undefined;
      throw error;
    }));
  }
  private change(edit: (records: Map<string, ChannelTaskMetadata>) => void) {
    const operation = this.tail
      .catch(() => {})
      .then(async () => {
        await this.ready();
        const next = new Map(this.records);
        edit(next);
        const retained = this.retained(next);
        await this.storage.write({
          version: 1,
          records: [...retained.values()],
        });
        this.records = retained;
      });
    this.tail = operation;
    void operation.catch(() => {});
    return operation;
  }
  put(metadata: ChannelTaskMetadata): Promise<void> {
    let value: ChannelTaskMetadata;
    try {
      value = projection(metadata);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.change((records) => records.set(key(value), value));
  }
  remove(ref: ChannelTaskRef) {
    return this.change((records) => records.delete(key(ref)));
  }
  get(ref: ChannelTaskRef) {
    const value = this.records.get(key(ref));
    return value &&
      (running(value) ||
        (value.finishedAt ?? value.createdAt) > this.now() - RETENTION_MS)
      ? structuredClone({ ...value, resultAvailable: false })
      : undefined;
  }
  list() {
    return [...this.records.values()]
      .filter(
        (record) =>
          running(record) ||
          (record.finishedAt ?? record.createdAt) > this.now() - RETENTION_MS
      )
      .map((value) => structuredClone({ ...value, resultAvailable: false }));
  }
  flush() {
    return this.tail;
  }
}
