// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export type BatchStatus =
  | "waiting"
  | "invalid"
  | "reading"
  | "translating"
  | "saving"
  | "pendingSave"
  | "saved"
  | "failed"
  | "stopped";
export interface BatchRow {
  id: string;
  path: string;
  name: string;
  size: number;
  status: BatchStatus;
  output: string;
  error?: string;
  done: number;
  total: number;
}

export type TranslateFile = (
  row: BatchRow,
  source: string,
  signal: AbortSignal
) => Promise<string>;
export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Only unsaved translations survive a worker returning. Keep large strings out of the UI store. */
export function createFileQueue(io: {
  read(row: BatchRow): Promise<string>;
  save(row: BatchRow, content: string): Promise<string>;
}) {
  const pending = new Map<string, string>();
  async function save(row: BatchRow, content: string) {
    row.status = "saving";
    row.error = undefined;
    try {
      row.output = await io.save(row, content);
      pending.delete(row.id);
      row.status = "saved";
    } catch (error) {
      pending.set(row.id, content);
      row.error = `请检查可用空间或更换目录：${messageOf(error)}`;
      row.status = "pendingSave";
    }
  }
  async function run(
    rows: BatchRow[],
    translate: TranslateFile,
    signal: AbortSignal
  ) {
    let index = 0;
    async function work() {
      while (!signal.aborted && !pending.size && index < rows.length) {
        const row = rows[index++];
        row.status = "reading";
        row.done = row.total = 0;
        row.error = undefined;
        try {
          const source = await io.read(row);
          signal.throwIfAborted();
          if (!source.trim()) throw new Error("文件没有可翻译的正文");
          row.status = "translating";
          const content = await translate(row, source, signal);
          signal.throwIfAborted();
          if (!content.trim()) throw new Error("模型返回了空译文");
          await save(row, content);
        } catch (error) {
          row.status = signal.aborted ? "stopped" : "failed";
          if (!signal.aborted) row.error = messageOf(error);
        }
      }
    }
    await Promise.all([work(), work()]);
  }
  return {
    run,
    async resave(row: BatchRow) {
      const content = pending.get(row.id);
      if (content !== undefined) await save(row, content);
    },
    discard(id: string) {
      pending.delete(id);
    },
  };
}
