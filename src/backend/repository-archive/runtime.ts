// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionRepository } from "../chat/repository";
import type { BackendToolRuntime } from "../tools/runtime";
import { ToolRuntimeError } from "../tools/types";
import type {
  RepositoryRestoreCommand,
  RepositoryRestoreReceipt,
  RepositorySnapshot,
} from "../../shared/runtime/repository-archive";
import type { PreparedRepositorySnapshot } from "./snapshot";

/** Owns paired backup files until the native archive consumer releases its capture. */
export class RepositoryArchives {
  private captures = new Map<string, Promise<RepositorySnapshot>>();
  private releases = new Map<string, Promise<null>>();
  private snapshots = new Map<string, readonly PreparedRepositorySnapshot[]>();
  private stopping?: Promise<void>;
  private importing?: {
    key: string;
    promise: Promise<RepositoryRestoreReceipt>;
  };
  constructor(
    private sessions: SessionRepository,
    private tools: BackendToolRuntime,
    private beforeCapture: () => Promise<void> = async () => {},
    private restoreScope: (
      action: () => Promise<RepositoryRestoreReceipt>
    ) => Promise<RepositoryRestoreReceipt> = async (action) => action(),
    private afterRestore: () => Promise<void> = async () => {}
  ) {}
  private validateId(id: string) {
    if (
      typeof id !== "string" ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
    )
      throw new ToolRuntimeError(
        "INVALID_REPOSITORY_SNAPSHOT",
        "备份标识无效，请重新导出配置"
      );
  }
  export(id: string): Promise<RepositorySnapshot> {
    try {
      this.validateId(id);
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.stopping)
      return Promise.reject(
        new ToolRuntimeError("RUNTIME_STOPPED", "配置备份服务正在退出")
      );
    if (this.importing)
      return Promise.reject(
        new ToolRuntimeError(
          "REPOSITORY_RESTORING",
          "配置正在恢复，请稍后重试备份"
        )
      );
    if (this.releases.has(id))
      return Promise.reject(
        new ToolRuntimeError(
          "REPOSITORY_SNAPSHOT_RELEASING",
          "备份已结束，请重新导出配置"
        )
      );
    const pending = this.captures.get(id);
    if (pending) return pending;
    const previous = this.snapshots.get(id);
    if (previous)
      return Promise.resolve({
        id,
        sessions: previous[0].path,
        tools: previous[1].path,
      });
    if (this.captures.size + this.snapshots.size >= 2)
      return Promise.reject(
        new ToolRuntimeError(
          "REPOSITORY_SNAPSHOT_BUSY",
          "请等待当前配置备份完成后重试"
        )
      );
    const task = this.capture(id);
    this.captures.set(id, task);
    void task.finally(() => this.captures.delete(id)).catch(() => {});
    return task;
  }
  private async capture(id: string): Promise<RepositorySnapshot> {
    await this.beforeCapture();
    const sessions = await this.sessions.prepareSnapshot();
    try {
      const tools = await this.tools.captureRepositories(sessions);
      this.snapshots.set(id, [sessions, tools]);
      return { id, sessions: sessions.path, tools: tools.path };
    } catch (error) {
      await sessions.dispose();
      throw error;
    }
  }
  async release(id: string): Promise<null> {
    this.validateId(id);
    const prior = this.releases.get(id);
    if (prior) return prior;
    const released = (async () => {
      await this.captures.get(id)?.catch(() => {});
      const files = this.snapshots.get(id);
      if (files) {
        await Promise.all(files.map((file) => file.dispose()));
        this.snapshots.delete(id);
      }
      return null;
    })();
    this.releases.set(id, released);
    void released.finally(() => this.releases.delete(id)).catch(() => {});
    return released;
  }
  import(command: RepositoryRestoreCommand): Promise<RepositoryRestoreReceipt> {
    if (this.stopping)
      return Promise.reject(
        new ToolRuntimeError("RUNTIME_STOPPED", "配置恢复服务正在退出")
      );
    if (
      !command ||
      typeof command.operationId !== "string" ||
      !command.operationId ||
      command.operationId.length > 128 ||
      typeof command.merge !== "boolean" ||
      typeof command.sessions !== "string" ||
      !/^llm-chat\/session-transfer\/[a-zA-Z0-9-]+\.sqlite$/.test(
        command.sessions
      ) ||
      (command.tools !== undefined &&
        (typeof command.tools !== "string" ||
          !/^backend\/tool-transfer\/[a-zA-Z0-9-]+\.sqlite$/.test(
            command.tools
          ))) ||
      Object.keys(command).some(
        (key) => !["operationId", "sessions", "tools", "merge"].includes(key)
      )
    )
      return Promise.reject(
        new ToolRuntimeError(
          "INVALID_REPOSITORY_ARCHIVE",
          "数据库备份参数无效，请重新选择配置包"
        )
      );
    const input = structuredClone(command);
    const key = JSON.stringify([
      input.operationId,
      input.sessions,
      input.tools,
      input.merge,
    ]);
    if (this.importing)
      return this.importing.key === key
        ? this.importing.promise
        : Promise.reject(
            new ToolRuntimeError(
              "REPOSITORY_RESTORING",
              "另一份配置正在恢复，请稍后重试"
            )
          );
    const promise = (async () => {
      await this.beforeCapture();
      const sessionCommand = {
        operationId: input.operationId,
        relative: input.sessions,
        merge: input.merge,
      };
      const prior = await this.sessions.repositoryImportReceipt({
        ...sessionCommand,
        ...(input.tools ? { tools: input.tools } : {}),
      });
      if (prior) {
        await this.afterRestore();
        return { ...prior, taskCount: prior.taskCount ?? 0 };
      }
      const result = await this.restoreScope(() =>
        this.tools.withRepositoryRestore(
          input.tools,
          input.merge,
          async (companion) => {
            const receipt = await this.sessions.importRepository(
              sessionCommand,
              companion
            );
            return { ...receipt, taskCount: receipt.taskCount ?? 0 };
          }
        )
      );
      await this.afterRestore();
      return result;
    })();
    this.importing = { key, promise };
    void promise
      .finally(() => {
        if (this.importing?.promise === promise) this.importing = undefined;
      })
      .catch(() => {});
    return promise;
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopping = (async () => {
      await this.importing?.promise.catch(() => {});
      await Promise.allSettled(this.captures.values());
      await Promise.all(
        [...this.snapshots.keys()].map((id) => this.release(id))
      );
    })();
    return this.stopping;
  }
}
