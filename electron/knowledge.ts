// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");

import path from "node:path";
import { nativeArchiveRecoveryPending } from "./native-database-archive";
import {
  knowledgeArchiveRequest,
  type KnowledgeArchiveStatus,
  type KnowledgeArchiveRequest,
} from "../src/shared/runtime/knowledge-archive";
import { createRequire } from "node:module";

interface KnowledgeRuntimeBinding {
  new (dataDirectory: string): {
    initialize(): Promise<void>;
    archive?(operation: string): Promise<void>;
    execute(command: string, argumentsJson: string): Promise<string>;
  };
}

interface KnowledgeAddon {
  KnowledgeRuntime: KnowledgeRuntimeBinding;
}

type Runtime = InstanceType<KnowledgeRuntimeBinding>;

export class Knowledge {
  private runtime?: Runtime;
  private initialization?: Promise<void>;
  private readonly pending = new Set<Promise<unknown>>();
  private closing = false;
  private archiveId?: string;
  private archiveMode?: "capture" | "restore";

  private orphanedArchive = false;
  resetArchiveOwner() {
    if (this.archiveMode === "restore") this.orphanedArchive = true;
    else {
      this.archiveId = undefined;
      this.archiveMode = undefined;
    }
  }
  private releaseArchive() {
    if (this.archiveMode === "restore") this.initialization = undefined;
    this.archiveId = undefined;
    this.archiveMode = undefined;
    this.orphanedArchive = false;
  }

  archive(input: KnowledgeArchiveRequest): Promise<KnowledgeArchiveStatus> {
    const request = knowledgeArchiveRequest(input);
    if (request.action === "recover") {
      if (!this.orphanedArchive)
        return Promise.resolve(this.archiveId ? "busy" : "ready");
      if (this.pending.size) return Promise.resolve("busy");
      this.releaseArchive();
      return Promise.resolve("ready");
    }
    if (request.action === "begin") {
      if (this.closing || this.archiveId || this.pending.size)
        return Promise.resolve("busy");
      this.archiveId = request.id;
      this.archiveMode = request.mode;
    } else if (this.archiveId !== request.id) return Promise.resolve("changed");
    if (request.action === "end") {
      if (this.pending.size) return Promise.resolve("busy");
      this.releaseArchive();
      return Promise.resolve("ready");
    }
    return this.track(
      (async (): Promise<KnowledgeArchiveStatus> => {
        try {
          if (request.action === "validate" || request.action === "begin") {
            const runtime = this.getRuntime();
            if (!runtime.archive)
              throw Error("Knowledge archive capability is missing");
            await runtime.archive(
              request.action === "validate"
                ? "validate"
                : request.action === "begin" && request.mode === "capture"
                  ? "prepare"
                  : "settle"
            );
          }
          return "ready";
        } catch {
          if (request.action === "begin") this.releaseArchive();
          return "invalid";
        }
      })()
    );
  }

  constructor(
    private readonly userData: string,
    private readonly appPath: string,
    private readonly loadAddon: (file: string) => KnowledgeAddon = (file) =>
      createRequire(import.meta.url)(file) as KnowledgeAddon
  ) {
    if (nativeArchiveRecoveryPending(userData)) {
      this.archiveId = "startup";
      this.archiveMode = "restore";
      this.orphanedArchive = true;
    }
  }

  withAccess<T>(action: () => Promise<T>): Promise<T> {
    if (this.archiveId || this.closing)
      return Promise.reject(
        new Error("知识库配置归档正在操作，请等待完成后重试")
      );
    return this.track(Promise.resolve().then(action));
  }

  get hasPendingOperations() {
    return this.pending.size > 0;
  }

  private track<T>(operation: Promise<T>) {
    this.pending.add(operation);
    void operation
      .finally(() => this.pending.delete(operation))
      .catch(() => {});
    return operation;
  }

  private getRuntime() {
    if (!this.runtime) {
      const addon = this.loadAddon(
        path.join(this.appPath, "native-runtime/knowledge-addon.node")
      );
      this.runtime = new addon.KnowledgeRuntime(this.userData);
    }
    return this.runtime;
  }

  initialize() {
    if (this.archiveId)
      return Promise.reject(
        new Error("知识库配置归档正在操作，请等待完成后重试")
      );
    if (this.closing)
      return Promise.reject(new Error("Knowledge runtime is shutting down"));
    if (!this.initialization) {
      const task = this.track(
        Promise.resolve().then(() => this.getRuntime().initialize())
      );
      const initialization = task.catch((error) => {
        if (this.initialization === initialization)
          this.initialization = undefined;
        throw error;
      });
      this.initialization = initialization;
    }
    return this.initialization;
  }

  run(command: string, args: Record<string, unknown>) {
    if (this.archiveId)
      return Promise.reject(
        new Error("知识库配置归档正在操作，请等待完成后重试")
      );
    if (this.closing)
      return Promise.reject(new Error("Knowledge runtime is shutting down"));
    if (command === "knowledge_initialize")
      return this.track(this.initialize().then(() => null));
    return this.track(
      (async () => {
        await this.initialize();
        const result = await this.getRuntime().execute(
          command,
          JSON.stringify(args)
        );
        return JSON.parse(result) as unknown;
      })()
    );
  }

  async shutdown() {
    this.closing = true;
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }
}
