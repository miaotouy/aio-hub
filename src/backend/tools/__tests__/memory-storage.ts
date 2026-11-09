// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ToolRuntimeState,
  ToolRuntimeStorage,
  StoredToolTask,
} from "../storage";
import type {
  ToolTaskHistoryQuery,
  ToolTaskSnapshot,
} from "../../../shared/runtime/tools";
import { taskHistoryQuery } from "../task-history";
export class MemoryStorage implements ToolRuntimeStorage {
  value?: ToolRuntimeState;
  fail = false;
  private archived = new Map<string, StoredToolTask>();
  private order = new Map<string, number>();
  async read() {
    return structuredClone(this.value);
  }
  async write(value: ToolRuntimeState) {
    if (this.fail) throw new Error("disk unavailable");
    for (const record of value.tasks)
      if (!this.order.has(record.snapshot.id))
        this.order.set(record.snapshot.id, this.order.size);
    this.value = structuredClone(value);
  }
  private records() {
    return [...(this.value?.tasks ?? []), ...this.archived.values()].sort(
      (a, b) => this.order.get(a.snapshot.id)! - this.order.get(b.snapshot.id)!
    );
  }
  async findTask(key: { id: string } | { operationId: string }) {
    return structuredClone(
      this.records().find((record) =>
        "id" in key
          ? record.snapshot.id === key.id
          : record.snapshot.operationId === key.operationId
      )
    );
  }
  async history(input: ToolTaskHistoryQuery) {
    const query = taskHistoryQuery(input);
    const tasks = this.records()
      .map((record) => record.snapshot)
      .filter(
        (task) =>
          (!query.toolId || task.toolId === query.toolId) &&
          (!query.before ||
            task.createdAt < query.before.createdAt ||
            (task.createdAt === query.before.createdAt &&
              task.id < query.before.id))
      )
      .sort(
        (a, b) =>
          b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
      );
    const rows = tasks.slice(0, query.limit).map((task) => {
      const copy = structuredClone(task);
      delete copy.result;
      return copy;
    });
    const last = rows[rows.length - 1];
    return {
      tasks: rows,
      ...(tasks.length > query.limit && last
        ? { next: { createdAt: last.createdAt, id: last.id } }
        : {}),
    };
  }
  async project(filter: {
    toolId?: string;
    generationId?: string;
    results?: boolean;
    includeId?: string;
  }): Promise<ToolTaskSnapshot[]> {
    return this.records()
      .map((record) => record.snapshot)
      .filter(
        (task) =>
          (!filter.toolId ||
            task.toolId === filter.toolId ||
            task.id === filter.includeId) &&
          (!filter.generationId ||
            task.owner?.generationId === filter.generationId)
      )
      .map((task) => {
        const copy = structuredClone(task);
        if (!filter.results || (filter.toolId && copy.toolId !== filter.toolId))
          delete copy.result;
        return copy;
      });
  }
  async archive(ids: readonly string[], _at: number) {
    if (this.fail) throw new Error("disk unavailable");
    for (const id of ids) {
      const record = this.value?.tasks.find(
        (record) => record.snapshot.id === id
      );
      if (
        !record ||
        !["completed", "failed", "interrupted", "cancelled"].includes(
          record.snapshot.status
        )
      )
        throw new Error("Invalid archive");
    }
    for (const id of ids)
      this.archived.set(
        id,
        this.value!.tasks.find((record) => record.snapshot.id === id)!
      );
    if (this.value)
      this.value.tasks = this.value.tasks.filter(
        (record) => !ids.includes(record.snapshot.id)
      );
  }
}
