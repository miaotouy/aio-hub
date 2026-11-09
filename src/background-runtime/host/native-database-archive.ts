// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { ToolRuntimeError } from "../../backend/tools/types";
import {
  type NativeDatabaseArchiveRequest,
  type NativeDatabaseArchiveStatus,
} from "../../shared/runtime/native-database-archive";
export type NativeDatabaseArchivePort = (
  request: NativeDatabaseArchiveRequest
) => Promise<NativeDatabaseArchiveStatus>;
/** The native owner has no persistent SQLite connections. Its admission hold spans raw-file capture and restoration. */
export class NativeDatabaseArchive {
  private id?: string;
  private recovering: Promise<void>;
  constructor(
    private port: NativeDatabaseArchivePort,
    prepared: Promise<void>,
    private domain: "knowledge" | "recall",
    private includesPath: (path: string) => boolean,
    private active: () => boolean = () => false
  ) {
    this.recovering = prepared.then(() =>
      this.request({ action: "recover", id: randomUUID() })
    );
    void this.recovering.catch(() => {});
  }
  private async request(request: NativeDatabaseArchiveRequest) {
    const status = await this.port(request);
    if (status === "ready") return;
    if (status === "busy")
      throw new ToolRuntimeError(
        `REPOSITORY_${this.domain.toUpperCase()}_ACTIVE`,
        this.domain === "knowledge"
          ? "请等待知识库操作完成，再操作配置归档"
          : "请等待思绪集操作完成，再操作配置归档"
      );
    throw new ToolRuntimeError(
      `REPOSITORY_${this.domain.toUpperCase()}_INVALID`,
      status === "changed"
        ? "原生数据库归档持有状态已变化，请重新操作"
        : "原生数据库损坏或关联文件缺失，请检查备份内容"
    );
  }
  async scope<T>(action: () => Promise<T>, mode: "capture" | "restore") {
    await this.recovering;
    if (this.active())
      throw new ToolRuntimeError(
        "REPOSITORY_" + this.domain.toUpperCase() + "_ACTIVE",
        "请等待思绪集备份操作完成，再操作配置归档"
      );
    const id = randomUUID();
    await this.request({ action: "begin", id, mode });
    this.id = id;
    let failed = false;
    try {
      return await action();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      this.id = undefined;
      await this.request({ action: "end", id }).catch((error) => {
        if (!failed) throw error;
      });
    }
  }
  async validate(paths?: readonly string[]) {
    if (paths && !paths.some(this.includesPath)) return;
    if (!this.id) throw Error("Native database archive scope is missing");
    await this.request({ action: "validate", id: this.id });
  }
}
