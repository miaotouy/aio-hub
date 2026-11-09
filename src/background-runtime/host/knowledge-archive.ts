// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { ToolRuntimeError } from "../../backend/tools/types";
import {
  isKnowledgeArchivePath,
  type KnowledgeArchiveRequest,
  type KnowledgeArchiveStatus,
} from "../../shared/runtime/knowledge-archive";
export type KnowledgeArchivePort = (
  request: KnowledgeArchiveRequest
) => Promise<KnowledgeArchiveStatus>;
/** The native owner has no persistent SQLite connections. Its admission hold spans raw-file capture and restoration. */
export class NativeKnowledgeArchive {
  private id?: string;
  private recovering: Promise<void>;
  constructor(
    private port: KnowledgeArchivePort,
    prepared: Promise<void>
  ) {
    this.recovering = prepared.then(() =>
      this.request({ action: "recover", id: randomUUID() })
    );
    void this.recovering.catch(() => {});
  }
  private async request(request: KnowledgeArchiveRequest) {
    const status = await this.port(request);
    if (status === "ready") return;
    if (status === "busy")
      throw new ToolRuntimeError(
        "REPOSITORY_KNOWLEDGE_ACTIVE",
        "请等待知识库操作完成，再操作配置归档"
      );
    throw new ToolRuntimeError(
      "REPOSITORY_KNOWLEDGE_INVALID",
      status === "changed"
        ? "知识库归档持有状态已变化，请重新操作"
        : "知识库数据库损坏或关联文件缺失，请检查备份内容"
    );
  }
  async scope<T>(action: () => Promise<T>, mode: "capture" | "restore") {
    await this.recovering;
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
    if (paths && !paths.some(isKnowledgeArchivePath)) return;
    if (!this.id) throw Error("Knowledge archive scope is missing");
    await this.request({ action: "validate", id: this.id });
  }
}
