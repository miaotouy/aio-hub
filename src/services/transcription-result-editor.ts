// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  TranscriptionResultSave,
  TranscriptionResultSnapshot,
} from "../shared/transcription/results";
import type { TranscriptionResultDeletes } from "./transcription-result-deletions";
interface Storage {
  load(): Promise<TranscriptionResultSave[]>;
  save(commands: TranscriptionResultSave[]): Promise<void>;
}
interface Client {
  readResult(assetId: string): Promise<TranscriptionResultSnapshot>;
  saveResult(
    command: TranscriptionResultSave
  ): Promise<TranscriptionResultSnapshot>;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const definitive = (error: unknown) =>
  /^(TRANSCRIPTION_RESULT_(INVALID|CONFLICT|OPERATION_CONFLICT)|TRANSCRIPTION_ACTIVE_TASK|TRANSCRIPTION_RESULT_DELETE_PENDING|ASSET_REMOVAL_PENDING|TRANSCRIPTION_ASSET_MISSING)$/.test(
    (error as { code?: string })?.code ?? ""
  );
/** A single commanding window serializes its immutable save outbox across editor instances. */
export class TranscriptionResultSaves {
  private commands?: TranscriptionResultSave[];
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private client: Client,
    private storage: Storage,
    private deletes?: TranscriptionResultDeletes
  ) {}
  private async load() {
    if (this.commands) return this.commands;
    const commands = await this.storage.load();
    if (
      !Array.isArray(commands) ||
      commands.length > 32 ||
      commands.some(
        (c) =>
          !c ||
          typeof c !== "object" ||
          Object.keys(c).some(
            (k) =>
              !["operationId", "assetId", "expectedRevision", "text"].includes(
                k
              )
          ) ||
          typeof c.operationId !== "string" ||
          !/^[a-zA-Z0-9_-]{1,256}$/.test(c.operationId) ||
          typeof c.assetId !== "string" ||
          !/^[a-zA-Z0-9_-]{1,256}$/.test(c.assetId) ||
          typeof c.expectedRevision !== "string" ||
          !/^[a-f0-9]{64}$/.test(c.expectedRevision) ||
          typeof c.text !== "string" ||
          new TextEncoder().encode(c.text).byteLength > 32 * 1024 * 1024
      ) ||
      new Set(commands.map((c) => c.operationId)).size !== commands.length ||
      new Set(commands.map((c) => c.assetId)).size !== commands.length
    )
      throw Error("转写待确认保存记录损坏，原记录已保留，请检查数据目录");
    return (this.commands = clone(commands));
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const task = this.queue.catch(() => {}).then(action);
    this.queue = task;
    return task;
  }
  private async remove(command: TranscriptionResultSave) {
    const rest = (await this.load()).filter(
      (c) => c.operationId !== command.operationId
    );
    await this.storage.save(clone(rest));
    this.commands = rest;
  }
  private async attempt(command: TranscriptionResultSave) {
    let result: TranscriptionResultSnapshot;
    try {
      result = await this.client.saveResult(clone(command));
    } catch (error) {
      if (definitive(error)) await this.remove(command);
      throw error;
    }
    await this.remove(command);
    return result;
  }
  pending(assetId: string) {
    return this.serial(async () => {
      const command = (await this.load()).find((c) => c.assetId === assetId);
      return command ? clone(command) : undefined;
    });
  }
  save(
    snapshot: TranscriptionResultSnapshot,
    text: string
  ): Promise<TranscriptionResultSnapshot> {
    const baseline = clone(snapshot);
    return this.serial(async () => {
      const entries = await this.load(),
        prior = entries.find((c) => c.assetId === baseline.assetId);
      if (prior) {
        const result = await this.attempt(prior);
        if (prior.text === text) return result;
        if (baseline.revision === prior.expectedRevision)
          baseline.revision = result.revision;
      }
      const command = {
        operationId: crypto.randomUUID(),
        assetId: baseline.assetId,
        expectedRevision: baseline.revision,
        text,
      };
      const next = [...(await this.load()), command];
      if (
        next.length > 32 ||
        new TextEncoder().encode(JSON.stringify(next)).byteLength >
          64 * 1024 * 1024
      )
        throw Error("待确认的转写保存过多，请先重试已有保存");
      await this.storage.save(clone(next));
      this.commands = next;
      return this.attempt(command);
    });
  }
  async open(assetId: string) {
    await this.deletes?.recover(assetId);
    const pending = await this.pending(assetId),
      snapshot = await this.client.readResult(assetId);
    let current = pending
      ? { ...snapshot, revision: pending.expectedRevision, text: pending.text }
      : snapshot;
    return {
      get snapshot() {
        return clone(current);
      },
      remove: async () => {
        if (!this.deletes)
          throw Error("转写删除入口尚未就绪，请重新打开后重试");
        const result = await this.deletes.remove(current);
        current = clone(result);
        return result;
      },
      save: async (text: string) => {
        const result = await this.save(current, text);
        current = clone(result);
        return result;
      },
    };
  }
}
export type TranscriptionResultDraft = Awaited<
  ReturnType<TranscriptionResultSaves["open"]>
>;
