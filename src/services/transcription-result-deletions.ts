// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  TranscriptionResultDelete,
  TranscriptionResultSnapshot,
} from "../shared/transcription/results";
interface Client {
  deleteResult(
    command: TranscriptionResultDelete
  ): Promise<TranscriptionResultSnapshot>;
}
interface Storage {
  load(): Promise<TranscriptionResultDelete[]>;
  save(commands: TranscriptionResultDelete[]): Promise<void>;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const definitive = (error: unknown) =>
  /^(TRANSCRIPTION_RESULT_(INVALID|CONFLICT|OPERATION_CONFLICT|DELETE_PENDING|DELETE_INTERRUPTED)|ASSET_REMOVAL_PENDING|TRANSCRIPTION_ASSET_MISSING)$/.test(
    (error as { code?: string })?.code ?? ""
  );
/** A retry confirms the original destructive command, even after a newer transcription exists. */
export class TranscriptionResultDeletes {
  private commands?: TranscriptionResultDelete[];
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private client: Client,
    private storage: Storage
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
            (key) =>
              !["operationId", "assetId", "expectedRevision"].includes(key)
          ) ||
          typeof c.operationId !== "string" ||
          !/^[a-zA-Z0-9_-]{1,256}$/.test(c.operationId) ||
          typeof c.assetId !== "string" ||
          !/^[a-zA-Z0-9_-]{1,256}$/.test(c.assetId) ||
          typeof c.expectedRevision !== "string" ||
          !/^[a-f0-9]{64}$/.test(c.expectedRevision)
      ) ||
      new Set(commands.map((c) => c.operationId)).size !== commands.length ||
      new Set(commands.map((c) => c.assetId)).size !== commands.length
    )
      throw Error("转写待确认删除记录损坏，原记录已保留，请检查数据目录");
    return (this.commands = clone(commands));
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const work = this.queue.catch(() => {}).then(action);
    this.queue = work;
    return work;
  }
  private async clear(command: TranscriptionResultDelete) {
    const rest = (await this.load()).filter(
      (c) => c.operationId !== command.operationId
    );
    await this.storage.save(clone(rest));
    this.commands = rest;
  }
  private async attempt(command: TranscriptionResultDelete) {
    let result: TranscriptionResultSnapshot;
    try {
      result = await this.client.deleteResult(clone(command));
    } catch (error) {
      if (definitive(error)) await this.clear(command);
      throw error;
    }
    await this.clear(command);
    return result;
  }
  recover(assetId: string) {
    return this.serial(async () => {
      const command = (await this.load()).find((c) => c.assetId === assetId);
      return command ? this.attempt(command) : undefined;
    });
  }
  remove(snapshot: TranscriptionResultSnapshot) {
    const baseline = clone(snapshot);
    return this.serial(async () => {
      const entries = await this.load();
      let command = entries.find((c) => c.assetId === baseline.assetId);
      if (!command) {
        if (entries.length >= 32)
          throw Error("待确认的转写删除过多，请先重试已有删除");
        command = {
          operationId: crypto.randomUUID(),
          assetId: baseline.assetId,
          expectedRevision: baseline.revision,
        };
        const next = [...entries, command];
        await this.storage.save(clone(next));
        this.commands = next;
      }
      return this.attempt(command);
    });
  }
}
