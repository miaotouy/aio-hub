// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue, ToolArguments } from "../../shared/runtime/tools";
import type { ChatAgent } from "../../shared/agents/types";
import {
  createExportAssetResolver,
  messageAssetOwnerId,
} from "../../shared/agents/asset-bindings";
import { hasAssetReference } from "../../shared/agents/asset-refs";
import { FrozenExports } from "./frozen-exports";
import { formatInTimeZone } from "date-fns-tz";
import {
  renderSessionMarkdownTree,
  type ExportProfile,
} from "../../shared/chat/session-reading";
import { portableSessionPart } from "../../shared/chat/content";
import { filterSessionExportReasoning } from "../../shared/chat/export-content";
import {
  exportSessionAsBackupJson,
  SESSION_BACKUP_MAX_BYTES,
} from "../../shared/chat/session-backup";
import {
  filterSessionExportRoles,
  EXPORT_MESSAGE_ROLES,
  validExportNodeIds,
  STEP_MODES,
} from "../../shared/chat/export-roles";
import { getEffectiveMessageCount } from "../../shared/chat/session-message-count";
import {
  SESSION_EXPORT_TOOL,
  type SessionPreviewCommand,
  type SessionSaveCommand,
} from "../../shared/runtime/session-exports";
import { SessionRepositoryError } from "./document";
import type { SessionRepository } from "./repository";
import { prepareSelectedFile } from "../file-operator/selected-output";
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
function command(value: unknown): SessionPreviewCommand {
  assertArguments(value);
  const keys = [
    "session",
    "activeLeafId",
    "format",
    "options",
    "exportedAt",
    "timezone",
  ];
  if (
    Object.keys(value).some((k) => !keys.includes(k)) ||
    (value.activeLeafId !== undefined &&
      (typeof value.activeLeafId !== "string" ||
        !value.activeLeafId ||
        value.activeLeafId.length > 256)) ||
    !["markdown", "text", "json", "raw", "backup"].includes(
      String(value.format)
    ) ||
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
    "includeReasoning",
    "bodyOnly",
    "includeSpeaker",
    "convertHtmlToMarkdown",
  ];
  if (
    Object.keys(options).some(
      (k) => !["roles", "nodeIds", "stepMode", ...flags].includes(k)
    ) ||
    !validExportNodeIds(options.nodeIds) ||
    (options.stepMode !== undefined &&
      !STEP_MODES.some((mode) => mode === options.stepMode)) ||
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
  return structuredClone(value) as unknown as SessionPreviewCommand;
}
function saveCommand(value: unknown): SessionSaveCommand {
  assertArguments(value);
  if (
    Object.keys(value).some(
      (key) => !["previewId", "destination", "expectedDigest"].includes(key)
    ) ||
    typeof value.previewId !== "string" ||
    !value.previewId ||
    value.previewId.length > 128 ||
    typeof value.destination !== "string" ||
    !value.destination ||
    value.destination.length > 4096 ||
    typeof value.expectedDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.expectedDigest)
  )
    invalid();
  return value as unknown as SessionSaveCommand;
}
/** Previews freeze saved data and presentation; accepted saves publish those exact bytes. */
export class SessionExports {
  private active = 0;
  private frozen = new FrozenExports("SESSION_EXPORT");
  constructor(
    private root: string,
    private repository: SessionRepository,
    private profiles: () => Promise<ExportProfile[]>,
    private getAgent?: (id: string) => Promise<ChatAgent | null>
  ) {}
  private async render(
    input: SessionPreviewCommand,
    context: ToolCallContext
  ): Promise<string> {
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
        ? filterSessionExportReasoning(
            filterSessionExportRoles(
              saved.detail,
              input.options.roles,
              input.options.nodeIds && new Set(input.options.nodeIds)
            ),
            input.options.includeReasoning
          )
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
        input.options.bodyOnly || input.options.includeModelInfo === false
          ? []
          : await this.profiles();
      context.signal.throwIfAborted();
      const authors = new Map<string, ChatAgent | null>();
      for (const node of Object.values(saved.detail.nodes)) {
        const id = messageAssetOwnerId(node.metadata, node.role);
        if (
          !this.getAgent ||
          !id ||
          authors.has(id) ||
          (!node.metadata?.assetBindings &&
            !node.content.some((part) => hasAssetReference(part.text)))
        )
          continue;
        context.signal.throwIfAborted();
        authors.set(id, await this.getAgent(id));
      }
      const resolveAssets = await createExportAssetResolver(
        authors,
        this.getAgent,
        context.signal
      );
      content = await renderSessionMarkdownTree(
        saved.index,
        saved.detail,
        {
          ...input.options,
          readingFormat: input.format === "text" ? "text" : "markdown",
          convertHtmlToMarkdown:
            input.format === "text" || input.options.convertHtmlToMarkdown,
        },
        {
          signal: context.signal,
          maxBytes: SESSION_BACKUP_MAX_BYTES,
          now: () => new Date(input.exportedAt),
          formatDateTime: (value, pattern) =>
            formatInTimeZone(value, input.timezone, pattern),
          resolveAssets,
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
    return content;
  }
  tool(): ToolService {
    return {
      id: SESSION_EXPORT_TOOL,
      name: "会话导出",
      dispose: () => this.frozen.clear(),
      methods: (["preview", "save", "release"] as const).map<ToolMethod>(
        (method) => ({
          ...(method !== "save" ? { kind: "query" as const } : {}),
          completionBound: true,
          defaultTimeoutMs: 30000,
          summarizeRequest: () => null,
          ...(method === "save"
            ? {
                reserveRequest: (
                  args: Readonly<ToolArguments>,
                  taskId: string
                ) => {
                  const input = saveCommand(args);
                  return this.frozen.reserve(
                    input.previewId,
                    input.expectedDigest,
                    taskId
                  );
                },
              }
            : {}),
          metadata: {
            name: method,
            displayName:
              method === "preview"
                ? "预览会话导出"
                : method === "save"
                  ? "导出会话"
                  : "关闭导出预览",
            parameters: [],
            returnType: "object",
            agentCallable: false,
          },
          invoke: async (args, context): Promise<JsonValue> => {
            if (method === "release") {
              assertArguments(args);
              if (
                Object.keys(args).length !== 1 ||
                typeof args.previewId !== "string"
              )
                invalid();
              this.frozen.release(args.previewId);
              return null;
            }
            if (method === "preview" && this.active >= 2)
              throw new ToolRuntimeError(
                "SESSION_EXPORT_BUSY",
                "正在生成的导出较多，请稍后重试"
              );
            this.active++;
            try {
              if (method === "preview") {
                context.reportProgress("正在生成会话导出", 0.1);
                return {
                  ...this.frozen.capture(
                    await this.render(command(args), context)
                  ),
                };
              }
              const input = saveCommand(args);
              const entry = this.frozen.reserved(
                input.previewId,
                input.expectedDigest,
                context.taskId
              );
              const output = await prepareSelectedFile(
                this.root,
                input.destination,
                SESSION_BACKUP_MAX_BYTES,
                context
              );
              context.reportProgress("正在保存会话导出", 0.8);
              await output.publish(Buffer.from(entry.content, "utf8"));
              context.reportProgress("会话导出完成", 1);
              return { path: output.destination, bytes: entry.bytes };
            } catch (error) {
              if (error instanceof SessionRepositoryError)
                throw new ToolRuntimeError(error.code, error.message);
              throw error;
            } finally {
              this.active--;
            }
          },
        })
      ),
    };
  }
}
