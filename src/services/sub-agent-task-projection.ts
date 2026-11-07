// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SubAgentTaskSnapshot } from "../shared/runtime/sub-agents";
import type { BackgroundTaskState } from "./background-tasks/types";
interface Client {
  list(): Promise<SubAgentTaskSnapshot[]>;
  cancel(taskId: string): Promise<SubAgentTaskSnapshot>;
  sendMessage(command: {
    operationId: string;
    taskId: string;
    message: string;
  }): Promise<{ taskId: string; appended: boolean; nodeId?: string }>;
}
/** Window-local read cache. The shared backend owns execution, persistence and recovery. */
export class SubAgentTaskProjection {
  private tasks = new Map<string, SubAgentTaskSnapshot>();
  private listeners = new Set<() => void>();
  private mutations = new Map<string, number>();
  private stamp = 0;
  private guidance = new Map<
    string,
    { message: string; operationId: string }
  >();
  private pending?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  error: string | null = null;
  constructor(
    private client: Client,
    private interval = 900
  ) {}
  listTasks(filter?: {
    states?: BackgroundTaskState[];
    parentTaskId?: string;
  }) {
    return [...this.tasks.values()]
      .filter(
        (task) =>
          (!filter?.states || filter.states.includes(task.state)) &&
          (filter?.parentTaskId === undefined ||
            task.parentTaskId === filter.parentTaskId)
      )
      .sort(
        (a, b) =>
          b.updatedAt.localeCompare(a.updatedAt) ||
          b.createdAt.localeCompare(a.createdAt)
      )
      .map((task) => structuredClone(task));
  }
  getSnapshot(taskId: string) {
    const task = this.tasks.get(taskId);
    return task ? structuredClone(task) : undefined;
  }
  private merge(task: SubAgentTaskSnapshot) {
    const previous = this.tasks.get(task.taskId);
    if (!previous || task.seq >= previous.seq)
      this.tasks.set(task.taskId, structuredClone(task));
  }
  private notify() {
    for (const listener of this.listeners) listener();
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
        clearTimeout(this.timer);
        if (this.listeners.size)
          this.timer = setTimeout(() => this.poll(), this.interval);
      });
  }
  refresh(): Promise<void> {
    if (this.pending) return this.pending;
    const started = this.stamp;
    return (this.pending = this.client
      .list()
      .then((tasks) => {
        const ids = new Set(tasks.map((task) => task.taskId));
        for (const task of tasks) this.merge(task);
        for (const id of this.tasks.keys())
          if (!ids.has(id) && (this.mutations.get(id) ?? 0) <= started) {
            this.tasks.delete(id);
            this.mutations.delete(id);
          }
        this.error = null;
        this.notify();
      })
      .catch((error) => {
        this.error =
          error instanceof Error ? error.message : "任务暂时无法更新，请重试";
        this.notify();
        throw error;
      })
      .finally(() => {
        this.pending = undefined;
      }));
  }
  async cancel(taskId: string) {
    const task = await this.client.cancel(taskId);
    this.mutations.set(taskId, ++this.stamp);
    this.merge(task);
    this.notify();
    return task;
  }
  async appendGuidance(taskId: string, message: string) {
    let operation = this.guidance.get(taskId);
    if (!operation || operation.message !== message) {
      operation = { message, operationId: crypto.randomUUID() };
      this.guidance.set(taskId, operation);
    }
    const result = await this.client.sendMessage({ taskId, ...operation });
    if (this.guidance.get(taskId) === operation) this.guidance.delete(taskId);
    return result;
  }
  sendMessage(command: Parameters<Client["sendMessage"]>[0]) {
    return this.client.sendMessage(command);
  }
}
