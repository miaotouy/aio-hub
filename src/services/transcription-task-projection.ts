// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  TranscriptionSubmit,
  TranscriptionTaskRecord,
} from "../shared/transcription/runtime";
import type { TranscriptionConfig } from "../shared/transcription/types";
interface Client {
  submit(command: TranscriptionSubmit): Promise<TranscriptionTaskRecord>;
  list(
    version?: string
  ): Promise<{ version: string; tasks?: TranscriptionTaskRecord[] }>;
  get(id: string): Promise<TranscriptionTaskRecord>;
  cancel(id: string): Promise<TranscriptionTaskRecord>;
  hide(ids: string[]): Promise<null>;
}
interface Storage {
  load(): Promise<TranscriptionSubmit[]>;
  save(entries: TranscriptionSubmit[]): Promise<void>;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
/** Read cache plus a window-owned immutable command outbox. Backend acceptance owns every task. */
export class TranscriptionTaskProjection {
  private records = new Map<string, TranscriptionTaskRecord>();
  private hidden = new Set<string>();
  private listeners = new Set<() => void>();
  private version?: string;
  private stamp = 0;
  private reading?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private commands?: TranscriptionSubmit[];
  private queue: Promise<unknown> = Promise.resolve();
  private submissions = new Map<string, Promise<TranscriptionTaskRecord>>();
  private readError = "";
  private commandError = "";
  get error() {
    return this.commandError || this.readError;
  }
  constructor(
    private client: Client,
    private storage: Storage,
    private interval = 900
  ) {}
  listTasks() {
    return [...this.records.values()]
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
      .map(clone);
  }
  get pendingCount() {
    return this.commands?.length ?? 0;
  }
  private notify() {
    for (const listener of this.listeners) listener();
  }
  private report(error: unknown, read = false) {
    const message =
      error instanceof Error ? error.message : "转写任务暂时无法更新，请重试";
    if (read) this.readError = message;
    else this.commandError = message;
    this.notify();
  }
  private merge(task: TranscriptionTaskRecord) {
    if (task.hiddenAt) this.hidden.add(task.id);
    const previous = this.records.get(task.id);
    if (!previous || task.revision >= previous.revision) {
      if (this.hidden.has(task.id)) this.records.delete(task.id);
      else this.records.set(task.id, clone(task));
    }
    this.version = undefined;
    this.stamp++;
    this.notify();
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.poll();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        clearTimeout(this.timer);
        this.timer = undefined;
      }
    };
  }
  private poll() {
    clearTimeout(this.timer);
    void this.refresh()
      .catch(() => {})
      .finally(() => {
        if (this.listeners.size)
          this.timer = setTimeout(() => this.poll(), this.interval);
      });
  }
  refresh(): Promise<void> {
    if (this.reading) return this.reading;
    return (this.reading = (async () => {
      try {
        for (;;) {
          const stamp = this.stamp;
          const result = await this.client.list(this.version);
          if (stamp !== this.stamp) continue;
          if (result.tasks)
            this.records = new Map(
              result.tasks
                .filter((task) => !this.hidden.has(task.id))
                .map((task) => [task.id, clone(task)])
            );
          this.version = result.version;
          this.readError = "";
          this.notify();
          return;
        }
      } catch (error) {
        this.report(error, true);
        throw error;
      } finally {
        this.reading = undefined;
      }
    })());
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const task = this.queue.catch(() => {}).then(action);
    this.queue = task;
    return task;
  }
  private async load() {
    if (this.commands) return this.commands;
    const saved = await this.storage.load();
    const ids = new Set<string>();
    if (
      !Array.isArray(saved) ||
      saved.length > 128 ||
      saved.some((entry) => {
        if (
          !entry ||
          typeof entry !== "object" ||
          Array.isArray(entry) ||
          Object.keys(entry).some(
            (key) => !["operationId", "assetId", "overrideConfig"].includes(key)
          ) ||
          typeof entry.operationId !== "string" ||
          !/^[a-zA-Z0-9_-]{1,256}$/.test(entry.operationId) ||
          typeof entry.assetId !== "string" ||
          !/^[a-zA-Z0-9_-]{1,256}$/.test(entry.assetId) ||
          ids.has(entry.operationId) ||
          (entry.overrideConfig !== undefined &&
            (!entry.overrideConfig ||
              typeof entry.overrideConfig !== "object" ||
              Array.isArray(entry.overrideConfig)))
        )
          return true;
        ids.add(entry.operationId);
        return false;
      })
    )
      throw Error("待确认转写提交记录损坏，原记录已保留，请检查数据目录");
    this.commands = clone(saved);
    this.notify();
    return this.commands;
  }
  private async attempt(command: TranscriptionSubmit) {
    let task: TranscriptionTaskRecord;
    try {
      task = await this.client.submit(clone(command));
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (
        code &&
        /^(TRANSCRIPTION_(INVALID_REQUEST|NOT_FOUND|ACTIVE_TASK|ASSET_MISSING|UNSUPPORTED)|ASSET_REMOVAL_PENDING)$/.test(
          code
        )
      ) {
        const remaining = (await this.load()).filter(
          (entry) => entry !== command
        );
        await this.storage.save(clone(remaining));
        this.commands = remaining;
      }
      throw error;
    }
    this.merge(task);
    const remaining = (await this.load()).filter((entry) => entry !== command);
    await this.storage.save(clone(remaining));
    this.commands = remaining;
    this.commandError = "";
    this.notify();
    return task;
  }
  recover() {
    return this.serial(async () => {
      try {
        for (const command of await this.load()) await this.attempt(command);
      } catch (error) {
        this.report(error);
        throw error;
      }
    });
  }
  submit(assetId: string, overrideConfig?: Partial<TranscriptionConfig>) {
    const previous = this.submissions.get(assetId);
    if (previous) return previous;
    const submittedConfig = overrideConfig ? clone(overrideConfig) : undefined;
    const task = this.serial(async () => {
      try {
        const entries = await this.load();
        const prior = entries.find((command) => command.assetId === assetId);
        if (prior) return await this.attempt(prior);
        if (entries.length >= 128)
          throw Error("待确认转写提交过多，请先重试未确认的提交");
        const command: TranscriptionSubmit = {
          operationId: crypto.randomUUID(),
          assetId,
          ...(submittedConfig ? { overrideConfig: submittedConfig } : {}),
        };
        const next = [...entries, command];
        await this.storage.save(clone(next));
        this.commands = next;
        this.notify();
        return await this.attempt(command);
      } catch (error) {
        this.report(error);
        throw error;
      }
    });
    this.submissions.set(assetId, task);
    void task
      .finally(() => {
        if (this.submissions.get(assetId) === task)
          this.submissions.delete(assetId);
      })
      .catch(() => {});
    return task;
  }
  async cancel(id: string) {
    try {
      const task = await this.client.cancel(id);
      this.merge(task);
      this.commandError = "";
      this.notify();
      return task;
    } catch (error) {
      this.report(error);
      throw error;
    }
  }
  async hide(ids: string[]) {
    if (!ids.length) return;
    try {
      await this.client.hide(ids);
      for (const id of ids) {
        this.hidden.add(id);
        this.records.delete(id);
      }
      this.stamp++;
      this.version = undefined;
      this.commandError = "";
      this.notify();
    } catch (error) {
      this.report(error);
      throw error;
    }
  }
  async detail(id: string) {
    return this.client.get(id);
  }
}
