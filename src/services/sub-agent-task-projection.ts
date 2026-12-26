// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  SubAgentHistoryPage,
  SubAgentHistoryQuery,
  SubAgentTaskSnapshot,
} from "../shared/runtime/sub-agents";
import type { BackgroundTaskState } from "./background-tasks/types";
interface Client {
  list(): Promise<SubAgentTaskSnapshot[]>;
  history(query: SubAgentHistoryQuery): Promise<SubAgentHistoryPage>;
  get(taskId: string): Promise<SubAgentTaskSnapshot>;
  cancel(taskId: string): Promise<SubAgentTaskSnapshot>;
  clearResult(taskId: string): Promise<SubAgentTaskSnapshot>;
  sendMessage(command: {
    operationId: string;
    taskId: string;
    message: string;
  }): Promise<{ taskId: string; appended: boolean; nodeId?: string }>;
}
/** Window-local read cache. The shared backend owns execution, persistence and recovery. */
export class SubAgentTaskProjection {
  private tasks = new Map<string, SubAgentTaskSnapshot>();
  private listeners = new Map<
    () => void,
    (() => Iterable<string>) | undefined
  >();
  private mutations = new Map<string, number>();
  private stamp = 0;
  private guidance = new Map<
    string,
    { message: string; operationId: string }
  >();
  private historyIds = new Set<string>();
  private historyStarted = false;
  private historyExpanded = false;
  private historyNext?: SubAgentHistoryQuery["before"];
  private historyPending?: Promise<void>;
  get hasMore() {
    return !this.historyStarted || !!this.historyNext;
  }
  get loadingHistory() {
    return !!this.historyPending;
  }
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
  /** A companion only needs navigation and queue state, not copies of every result. */
  childActivity(childSessionId: string) {
    return [...this.tasks.values()]
      .filter((task) => task.childSessionId === childSessionId)
      .map(({ taskId, createdAt, state }) => ({ taskId, createdAt, state }))
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) ||
          b.taskId.localeCompare(a.taskId)
      );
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
    for (const listener of this.listeners.keys()) listener();
  }
  subscribe(listener: () => void, observedIds?: () => Iterable<string>) {
    this.listeners.set(listener, observedIds);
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
      .then(async (tasks) => {
        const page = await this.client.history({ limit: 50 });
        if (!this.historyExpanded && !this.historyPending) {
          this.historyStarted = true;
          this.historyNext = page.next;
        }
        const fresh = new Set(
          [...tasks, ...page.tasks].map((task) => task.taskId)
        );
        const observed = new Set<string>();
        for (const ids of this.listeners.values()) {
          if (ids) for (const id of ids()) observed.add(id);
        }
        const reads = await Promise.allSettled(
          [...observed]
            .filter((id) => !fresh.has(id))
            .map((id) => this.client.get(id))
        );
        const older = reads.flatMap((read) =>
          read.status === "fulfilled" ? [read.value] : []
        );
        for (const task of [...page.tasks, ...older]) {
          this.merge(task);
        }
        const ids = new Set(
          [...tasks, ...page.tasks, ...older].map((task) => task.taskId)
        );
        for (const task of tasks) this.merge(task);
        for (const id of this.tasks.keys())
          if (
            !ids.has(id) &&
            !this.historyIds.has(id) &&
            !observed.has(id) &&
            (this.mutations.get(id) ?? 0) <= started
          ) {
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
  /** Read a snapshot immediately; only mounted consumers request recurring detail reads. */
  async ensure(taskId: string) {
    let task: SubAgentTaskSnapshot;
    try {
      task = await this.client.get(taskId);
    } catch (error) {
      this.error =
        error instanceof Error ? error.message : "任务暂时无法读取，请重试";
      this.notify();
      throw error;
    }
    this.mutations.set(taskId, ++this.stamp);
    this.merge(task);
    this.notify();
    return task;
  }
  loadMore(): Promise<void> {
    if (this.historyPending) return this.historyPending;
    if (!this.hasMore) return Promise.resolve();
    const expanding = !!this.historyNext;
    this.historyPending = this.client
      .history({
        limit: 50,
        ...(this.historyNext ? { before: this.historyNext } : {}),
      })
      .then((page) => {
        for (const task of page.tasks) {
          this.historyIds.add(task.taskId);
          this.merge(task);
        }
        this.historyStarted = true;
        this.historyExpanded ||= expanding;
        this.historyNext = page.next;
        this.error = null;
      })
      .catch((error) => {
        this.error =
          error instanceof Error
            ? error.message
            : "历史任务暂时无法读取，请重试";
        throw error;
      })
      .finally(() => {
        this.historyPending = undefined;
        this.notify();
      });
    this.notify();
    return this.historyPending;
  }
  async clearResult(taskId: string) {
    const task = await this.client.clearResult(taskId);
    this.mutations.set(taskId, ++this.stamp);
    this.merge(task);
    this.notify();
    return task;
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
