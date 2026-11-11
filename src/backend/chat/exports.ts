// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue } from "../../shared/runtime/tools";
import { createHash } from "node:crypto";
import { formatInTimeZone } from "date-fns-tz";
import {
  renderSessionMarkdownTree,
  type ExportProfile,
} from "../../shared/chat/session-reading";
import { portableSessionPart } from "../../shared/chat/content";
import {
  exportSessionAsBackupJson,
  SESSION_BACKUP_MAX_BYTES,
} from "../../shared/chat/session-backup";
import {
  filterSessionExportRoles,
  EXPORT_MESSAGE_ROLES,
} from "../../tools/llm-chat/utils/exportRoles";
import { getEffectiveMessageCount } from "../../tools/llm-chat/utils/sessionMessageCount";
import {
  SESSION_EXPORT_TOOL,
  type SessionPreviewCommand,
  type SessionPreviewResult,
} from "../../shared/runtime/session-exports";
import { SessionRepositoryError } from "./document";
import type { SessionRepository } from "./repository";
import { prepareSelectedFile } from "../file-operator/selected-output";
import type { FileReplacementJournals } from "../file-operator/transfer-journal";
import {
  ToolRuntimeError,
  assertArguments,
  type ToolService,
  type ToolMethod,
  type ToolCallContext,
} from "../tools/types";
function invalid(): never {
  throw new ToolRuntimeError(
    "SESSION_EXPORT_INVALID",
    "导出选项无效，请重新打开会话导出"
  );
}
function command(value: unknown, save: boolean): SessionPreviewCommand {
  assertArguments(value);
  const keys = [
    "session",
    "activeLeafId",
    "format",
    "options",
    "exportedAt",
    "timezone",
    ...(save ? ["destination", "expectedDigest"] : []),
  ];
  if (
    Object.keys(value).some((k) => !keys.includes(k)) ||
    (value.activeLeafId !== undefined &&
      (typeof value.activeLeafId !== "string" ||
        !value.activeLeafId ||
        value.activeLeafId.length > 256)) ||
    !["markdown", "json", "raw", "backup"].includes(String(value.format)) ||
    typeof value.exportedAt !== "string" ||
    value.exportedAt.length > 40 ||
    !Number.isFinite(Date.parse(value.exportedAt)) ||
    typeof value.timezone !== "string" ||
    value.timezone.length > 128
  )
    invalid();
  try {
    new Intl.DateTimeFormat("en", { timeZone: value.timezone });
  } catch {
    invalid();
  }
  assertArguments(value.session);
  assertArguments(value.options);
  const ref = value.session;
  if (
    Object.keys(ref).some((k) => !["id", "expectedRevision"].includes(k)) ||
    typeof ref.id !== "string" ||
    !ref.id ||
    ref.id.length > 256 ||
    !Number.isSafeInteger(ref.expectedRevision) ||
    Number(ref.expectedRevision) < 1
  )
    invalid();
  const options = value.options;
  const flags = [
    "includeUserProfile",
    "includeAgentInfo",
    "includeModelInfo",
    "includeTokenUsage",
    "includeAttachments",
    "includeErrors",
  ];
  if (
    Object.keys(options).some((k) => !["roles", ...flags].includes(k)) ||
    flags.some(
      (k) => options[k] !== undefined && typeof options[k] !== "boolean"
    ) ||
    (options.roles !== undefined &&
      (!Array.isArray(options.roles) ||
        options.roles.length > 4 ||
        options.roles.some((r) => !EXPORT_MESSAGE_ROLES.includes(r as never)) ||
        new Set(options.roles).size !== options.roles.length))
  )
    invalid();
  if (
    save &&
    (typeof value.destination !== "string" ||
      !value.destination ||
      value.destination.length > 4096 ||
      typeof value.expectedDigest !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.expectedDigest))
  )
    invalid();
  return structuredClone(value) as unknown as SessionPreviewCommand;
}
/** Rendering reads saved data. Saving rerenders the same presentation and checks the displayed digest before publication. */
export class SessionExports {
  private active = 0;
  constructor(
    private root: string,
    private repository: SessionRepository,
    private journals: FileReplacementJournals,
    private profiles: () => Promise<ExportProfile[]>
  ) {}
  private async render(
    input: SessionPreviewCommand,
    context: ToolCallContext
  ): Promise<SessionPreviewResult> {
    const [saved] = await this.repository.exportSessions([input.session]);
    context.signal.throwIfAborted();
    if (input.activeLeafId !== undefined) {
      if (
        !Object.prototype.hasOwnProperty.call(
          saved.detail.nodes,
          input.activeLeafId
        )
      )
        throw new ToolRuntimeError(
          "SESSION_EXPORT_READING_CHANGED",
          "当前阅读位置尚未保存，请保存会话后重新预览"
        );
      saved.detail.activeLeafId = input.activeLeafId;
    }
    const detail =
      input.format === "raw" || input.format === "json"
        ? filterSessionExportRoles(saved.detail, input.options.roles)
        : saved.detail;
    let content: string;
    if (input.format === "backup")
      content = exportSessionAsBackupJson(saved, {
        exportedAt: input.exportedAt,
      });
    else if (input.format === "raw")
      content = JSON.stringify(
        {
          index: portableSessionPart(saved.index),
          detail: portableSessionPart(detail),
        },
        null,
        2
      );
    else if (input.format === "json")
      content = JSON.stringify(
        {
          session: {
            id: saved.index.id,
            name: saved.index.name,
            createdAt: saved.index.createdAt,
            updatedAt: saved.index.updatedAt,
          },
          exportTime: input.exportedAt,
          totalNodes: getEffectiveMessageCount(detail.nodes, detail.rootNodeId),
          branchCount: Object.values(detail.nodes).reduce(
            (n, node) =>
              n + (node.childrenIds.length > 1 ? node.childrenIds.length : 0),
            0
          ),
          nodes: detail.nodes,
        },
        null,
        2
      );
    else {
      const profiles =
        input.options.includeModelInfo === false ? [] : await this.profiles();
      context.signal.throwIfAborted();
      content = await renderSessionMarkdownTree(
        saved.index,
        saved.detail,
        input.options,
        {
          signal: context.signal,
          maxBytes: SESSION_BACKUP_MAX_BYTES,
          now: () => new Date(input.exportedAt),
          formatDateTime: (value, pattern) =>
            formatInTimeZone(value, input.timezone, pattern),
          getProfileById: (id) => profiles.find((p) => p.id === id),
        }
      );
    }
    context.signal.throwIfAborted();
    if (Buffer.byteLength(content) > SESSION_BACKUP_MAX_BYTES)
      throw new ToolRuntimeError(
        "SESSION_EXPORT_TOO_LARGE",
        "导出内容超过 64 MiB，请使用分支导出"
      );
    return {
      content,
      digest: createHash("sha256").update(content).digest("hex"),
    };
  }
  tool(): ToolService {
    return {
      id: SESSION_EXPORT_TOOL,
      name: "会话导出",
      methods: (["preview", "save"] as const).map<ToolMethod>((method) => ({
        ...(method === "preview" ? { kind: "query" as const } : {}),
        completionBound: true,
        timeoutMs: 30000,
        summarizeRequest: () => null,
        metadata: {
          name: method,
          displayName: method === "preview" ? "预览会话导出" : "导出会话",
          parameters: [],
          returnType: "object",
          agentCallable: false,
        },
        invoke: async (args, context): Promise<JsonValue> => {
          if (this.active >= 2)
            throw new ToolRuntimeError(
              "SESSION_EXPORT_BUSY",
              "正在生成的导出较多，请稍后重试"
            );
          this.active++;
          try {
            const input = command(args, method === "save");
            const output =
              method === "save"
                ? await prepareSelectedFile(
                    this.root,
                    args.destination as string,
                    SESSION_BACKUP_MAX_BYTES,
                    context,
                    this.journals
                  )
                : undefined;
            context.reportProgress("正在生成会话导出", 0.1);
            const rendered = await this.render(input, context);
            if (!output) return { ...rendered };
            if (rendered.digest !== args.expectedDigest)
              throw new ToolRuntimeError(
                "SESSION_EXPORT_PREVIEW_CHANGED",
                "会话或关联信息已变化，请刷新预览后导出"
              );
            context.reportProgress("正在保存会话导出", 0.8);
            const bytes = Buffer.from(rendered.content, "utf8");
            await output.publish(bytes);
            context.reportProgress("会话导出完成", 1);
            return { path: output.destination, bytes: bytes.length };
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
