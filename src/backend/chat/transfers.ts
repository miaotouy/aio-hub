// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { SessionRepositoryError } from "./document";
import {
  SESSION_BACKUP_MAX_BYTES,
  SESSION_BACKUP_MAX_SESSIONS,
  exportSessionsAsZip,
  parseImportFile,
} from "../../shared/chat/session-backup";
import {
  SESSION_TRANSFER_TOOL,
  type SessionReference,
  type SessionImportResult,
} from "../../shared/runtime/session-transfers";
import { isEntityId } from "../../shared/runtime/entity-id";
import type { SessionRepository } from "./repository";
import type { createFileOperatorTool } from "../file-operator/runtime";
import { prepareSelectedFile } from "../file-operator/selected-output";
import type { FileReplacementJournals } from "../file-operator/transfer-journal";
import {
  assertArguments,
  ToolRuntimeError,
  ToolRecoveryError,
  type ToolCallContext,
  type ToolMethod,
  type ToolService,
} from "../tools/types";
function invalid(
  message = "会话文件操作参数无效，请重新选择文件与会话"
): never {
  throw new ToolRuntimeError("SESSION_TRANSFER_INVALID", message);
}
function references(value: unknown, empty = false): SessionReference[] {
  if (
    !Array.isArray(value) ||
    (!empty && !value.length) ||
    value.length > 65536
  )
    invalid();
  const ids = new Set<string>();
  for (const item of value) {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      Object.keys(item).some((k) => !["id", "expectedRevision"].includes(k)) ||
      !isEntityId(item.id) ||
      ids.has(item.id) ||
      !Number.isSafeInteger(item.expectedRevision) ||
      item.expectedRevision < 1
    )
      invalid("会话版本无效，请重新加载列表后重试");
    ids.add(item.id);
  }
  return value;
}
export class SessionTransfers {
  private active = 0;
  private closing = false;
  constructor(
    private root: string,
    private repository: SessionRepository,
    private journals: FileReplacementJournals,
    private reader: ReturnType<typeof createFileOperatorTool>,
    private afterImport: (ids: string[]) => Promise<void>
  ) {}
  private async import(
    value: unknown,
    context: ToolCallContext
  ): Promise<SessionImportResult> {
    assertArguments(value);
    if (
      Object.keys(value).some(
        (k) => !["path", "strategy", "existing"].includes(k)
      ) ||
      typeof value.path !== "string" ||
      value.path.length > 4096 ||
      !["keep", "overwrite", "skip"].includes(String(value.strategy))
    )
      invalid();
    const existing = references(value.existing, true);
    context.reportProgress("正在读取会话备份", 0.05);
    const bytes = await this.reader.readFileBytes(value.path, context);
    const parsed = await parseImportFile(bytes, {
      signal: context.signal,
      progress: (fraction) =>
        context.reportProgress("正在解析会话备份", 0.1 + fraction * 0.6),
    });
    context.signal.throwIfAborted();
    context.reportProgress("正在保存导入会话", 0.8);
    const result = await this.repository.importBatch({
      operationId: context.taskId,
      strategy: value.strategy as "keep" | "overwrite" | "skip",
      existing,
      sessions: parsed.sessions.map(({ index, detail }) => ({
        ...index,
        ...detail,
      })),
    });
    try {
      await this.afterImport(result.ids);
    } catch {
      throw new ToolRecoveryError(
        "SESSION_IMPORT_SAVED",
        "会话已保存，请重新加载列表；导入结果可在工具任务查看",
        result
      );
    }
    if (context.signal.aborted)
      throw new ToolRecoveryError(
        "SESSION_IMPORT_SAVED",
        "会话已保存，请重新加载列表查看导入结果",
        result
      );
    context.reportProgress("会话导入完成", 1);
    return result;
  }
  private async export(value: unknown, context: ToolCallContext) {
    assertArguments(value);
    if (
      Object.keys(value).some(
        (k) => !["sessions", "destination"].includes(k)
      ) ||
      typeof value.destination !== "string" ||
      value.destination.length > 4096
    )
      invalid();
    const selected = references(value.sessions);
    if (selected.length > SESSION_BACKUP_MAX_SESSIONS)
      invalid("每次最多导出 4096 个会话，请分批导出");
    const output = await prepareSelectedFile(
      this.root,
      value.destination,
      SESSION_BACKUP_MAX_BYTES,
      context,
      this.journals
    );
    context.reportProgress("正在读取已保存会话", 0.1);
    const saved = await this.repository.exportSessions(selected);
    context.signal.throwIfAborted();
    const bytes = await exportSessionsAsZip(saved, {
      signal: context.signal,
      progress: (fraction) =>
        context.reportProgress("正在打包会话", 0.2 + fraction * 0.7),
    });
    await output.publish(bytes);
    context.reportProgress("会话导出完成", 1);
    return { count: saved.length, path: output.destination };
  }
  tool(): ToolService {
    return {
      id: SESSION_TRANSFER_TOOL,
      name: "会话导入导出",
      initialize: () => {
        this.closing = false;
      },
      dispose: async () => {
        this.closing = true;
        await this.reader.dispose?.();
      },
      methods: (["import", "export"] as const).map<ToolMethod>((method) => ({
        timeoutMs: null,
        completionBound: true,
        summarizeRequest: () => null,
        metadata: {
          name: method,
          displayName: method === "import" ? "导入会话备份" : "导出会话备份",
          parameters: [],
          returnType: "object",
          agentCallable: false,
        },
        invoke: async (value, context) => {
          if (this.closing || this.active >= 2)
            throw new ToolRuntimeError(
              "SESSION_TRANSFER_BUSY",
              "正在处理的会话文件较多，请稍后重试"
            );
          this.active++;
          try {
            return method === "import"
              ? await this.import(value, context)
              : await this.export(value, context);
          } catch (error) {
            if (error instanceof SessionRepositoryError)
              throw new ToolRuntimeError(error.code, error.message);
            throw error;
          } finally {
            this.active--;
          }
        },
      })),
    };
  }
}
