// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ToolRuntimeState,
  ToolRuntimeStorage,
  ChatTaskHistoryScope,
  StoredToolTask,
} from "../storage";
import type {
  ToolTaskHistoryQuery,
  ToolTaskSnapshot,
} from "../../../shared/runtime/tools";
import { ToolRuntimeError } from "../types";
import { taskHistoryQuery } from "../task-history";
export class MemoryStorage implements ToolRuntimeStorage {
  value?: ToolRuntimeState;
  fail = false;
  private archived = new Map<string, StoredToolTask>();
  private order = new Map<string, number>();
  async read() {
    return structuredClone(this.value);
  }
  async write(value: ToolRuntimeState, taskIds?: readonly string[]) {
    if (this.fail) throw new Error("disk unavailable");
    for (const record of value.tasks)
      if (!this.order.has(record.snapshot.id))
        this.order.set(record.snapshot.id, this.order.size);
    if (taskIds === undefined) this.value = structuredClone(value);
    else {
      const selected = new Set(taskIds);
      const hot = [...(this.value?.tasks ?? [])];
      for (const record of value.tasks) {
        const id = record.snapshot.id;
        if (!selected.has(id)) continue;
        if (this.archived.has(id))
          this.archived.set(id, structuredClone(record));
        else {
          const index = hot.findIndex((current) => current.snapshot.id === id);
          if (index < 0) hot.push(structuredClone(record));
          else hot[index] = structuredClone(record);
        }
      }
      this.value = { ...structuredClone(value), tasks: hot };
    }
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
  async history(input: ToolTaskHistoryQuery, scope?: ChatTaskHistoryScope) {
    const query = taskHistoryQuery(input);
    const tasks = this.records()
      .map((record) => record.snapshot)
      .filter(
        (task) =>
          (!scope ||
            (task.owner?.sessionId === scope.sessionId &&
              task.agent?.id === scope.agentId &&
              scope.methods.includes(task.method))) &&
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
      const result = copy.result;
      delete copy.result;
      if (
        scope &&
        result &&
        typeof result === "object" &&
        !Array.isArray(result) &&
        Array.isArray(result.assetIds)
      )
        copy.result = { assetIds: result.assetIds };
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
  async clearResult(
    id: string,
    at: number,
    check: (record: StoredToolTask) => void
  ) {
    const current = this.records().find((record) => record.snapshot.id === id);
    if (!current)
      throw new ToolRuntimeError("TASK_NOT_FOUND", "工具任务不存在");
    const { result: body, ...summary } = current.snapshot;
    const record = structuredClone({ ...current, snapshot: summary });
    check(record);
    if (
      !["completed", "failed", "cancelled", "interrupted"].includes(
        record.snapshot.status
      )
    )
      throw new ToolRuntimeError(
        "TASK_RESULT_IN_USE",
        "任务执行尚未结束，请稍后重试"
      );
    const changed =
      record.snapshot.resultClearedAt === undefined && body !== undefined;
    if (changed) {
      if (this.fail) throw new Error("disk unavailable");
      const timestamp = Math.max(at, record.snapshot.updatedAt);
      record.snapshot.resultClearedAt = timestamp;
      if (this.archived.has(id)) this.archived.set(id, record);
      else if (this.value)
        this.value.tasks = this.value.tasks.map((current) =>
          current.snapshot.id === id ? record : current
        );
    }
    return { record, changed };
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
