// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ChatContextError } from "./context-command";
import { ContextDependencyError } from "../../tools/llm-chat/core/pipeline/errors";
import { createHash, randomUUID } from "node:crypto";
import { formatInTimeZone } from "date-fns-tz";
import { createBranchReader } from "../../shared/chat/branch-reading";
import type { ExportProfile } from "../../shared/chat/session-reading";
import {
  BRANCH_EXPORT_TOOL,
  type BranchPreviewCommand,
  type BranchSaveCommand,
} from "../../shared/runtime/branch-exports";
import type { SessionReference } from "../../shared/runtime/session-transfers";
import type { ChatContextPreviewCommand } from "../../shared/runtime/chat-context";
import type {
  ChatAttachmentTextCommand,
  ChatAttachmentTextResult,
} from "../../shared/runtime/chat-attachment-text";
import type { ContextPreviewData } from "../../tools/llm-chat/types/context";
import type { ChatAgent } from "../../shared/agents/types";
import type { ChatMessageNode } from "../../tools/llm-chat/types/message";
import type { UserProfile } from "../../shared/user-profiles/types";
import { EXPORT_MESSAGE_ROLES } from "../../tools/llm-chat/utils/exportRoles";
import { isEntityId } from "../../shared/runtime/entity-id";
import type { JsonValue } from "../../shared/runtime/tools";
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
export interface BranchExportPorts {
  getAgent(id: string): Promise<ChatAgent | null>;
  getUser(id: string): Promise<UserProfile | null>;
  profiles(): Promise<ExportProfile[]>;
  preview(
    command: ChatContextPreviewCommand,
    signal: AbortSignal
  ): Promise<ContextPreviewData | null>;
  readAttachments(
    command: ChatAttachmentTextCommand,
    signal: AbortSignal
  ): Promise<ChatAttachmentTextResult>;
}
const MAX_BYTES = 64 * 1024 * 1024;
const CACHE_BYTES = 128 * 1024 * 1024;
const TTL = 10 * 60 * 1000;
function invalid(): never {
  throw new ToolRuntimeError(
    "BRANCH_EXPORT_INVALID",
    "分支导出选项无效，请重新打开导出窗口"
  );
}
function identity(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 128 ||
    /[\x00-\x1f]/.test(value)
  )
    invalid();
  return value;
}
function reference(value: unknown): SessionReference {
  assertArguments(value);
  if (
    Object.keys(value).some((k) => !["id", "expectedRevision"].includes(k)) ||
    !isEntityId(value.id) ||
    !Number.isSafeInteger(value.expectedRevision) ||
    Number(value.expectedRevision) < 1
  )
    invalid();
  return value as unknown as SessionReference;
}
function previewCommand(value: unknown): BranchPreviewCommand {
  assertArguments(value);
  if (
    Object.keys(value).some(
      (k) =>
        ![
          "requestId",
          "session",
          "nodeId",
          "presetAgent",
          "contextAgent",
          "format",
          "options",
          "exportedAt",
          "timezone",
        ].includes(k)
    ) ||
    !isEntityId(value.nodeId) ||
    !["markdown", "json", "raw"].includes(String(value.format)) ||
    typeof value.exportedAt !== "string" ||
    value.exportedAt.length > 40 ||
    !Number.isFinite(Date.parse(value.exportedAt)) ||
    typeof value.timezone !== "string" ||
    value.timezone.length > 128
  )
    invalid();
  identity(value.requestId);
  reference(value.session);
  if (value.presetAgent !== undefined) reference(value.presetAgent);
  if (value.contextAgent !== undefined) reference(value.contextAgent);
  try {
    new Intl.DateTimeFormat("en", { timeZone: value.timezone });
  } catch {
    invalid();
  }
  assertArguments(value.options);
  const flags = [
    "includePreset",
    "mergePresetIntoMessages",
    "includeUserProfile",
    "includeAgentInfo",
    "includeModelInfo",
    "includeTokenUsage",
    "includeAttachments",
    "includeErrors",
    "useContextPipeline",
  ];
  const o = value.options;
  if (
    Object.keys(o).some((k) => !["roles", "range", ...flags].includes(k)) ||
    flags.some((k) => o[k] !== undefined && typeof o[k] !== "boolean") ||
    (o.roles !== undefined &&
      (!Array.isArray(o.roles) ||
        o.roles.length > 4 ||
        new Set(o.roles).size !== o.roles.length ||
        o.roles.some((r) => !EXPORT_MESSAGE_ROLES.includes(r as never)))) ||
    (o.range !== undefined &&
      (!Array.isArray(o.range) ||
        o.range.length !== 2 ||
        o.range.some((n) => !Number.isSafeInteger(n) || Number(n) < 1) ||
        Number(o.range[1]) < Number(o.range[0])))
  )
    invalid();
  const command = structuredClone(value) as unknown as BranchPreviewCommand;
  if (command.format === "raw" || !command.options.includePreset)
    delete command.presetAgent;
  if (command.format === "raw" || !command.options.useContextPipeline)
    delete command.contextAgent;
  return command;
}
function saveCommand(value: unknown): BranchSaveCommand {
  assertArguments(value);
  if (
    Object.keys(value).some(
      (k) =>
        !["previewId", "handoffId", "expectedDigest", "destination"].includes(k)
    ) ||
    typeof value.expectedDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.expectedDigest) ||
    typeof value.destination !== "string" ||
    !value.destination ||
    value.destination.length > 4096
  )
    invalid();
  identity(value.previewId);
  identity(value.handoffId);
  return value as unknown as BranchSaveCommand;
}
interface FrozenPreview {
  command: BranchPreviewCommand;
  content: string;
  digest: string;
  bytes: number;
  expires: number;
  released: boolean;
  reservation?: { id: string; expires: number; running: boolean };
}
/** Frozen backend previews bridge dynamic context work to persistent save tasks. */
export class BranchExports {
  private active = new Map<
    string,
    { abort: AbortController; owner: Promise<JsonValue> }
  >();
  private cache = new Map<string, FrozenPreview>();
  private stopping = false;
  private janitor?: ReturnType<typeof setInterval>;
  constructor(
    private root: string,
    private sessions: SessionRepository,
    private journals: FileReplacementJournals,
    private ports: BranchExportPorts
  ) {}
  private prune() {
    const now = Date.now();
    for (const [id, entry] of this.cache) {
      if (
        entry.reservation &&
        !entry.reservation.running &&
        entry.reservation.expires <= now
      )
        entry.reservation = undefined;
      if (!entry.reservation && (entry.released || entry.expires <= now))
        this.cache.delete(id);
    }
  }
  private frozen(input: BranchSaveCommand) {
    this.prune();
    const entry = this.cache.get(input.previewId);
    if (!entry || entry.digest !== input.expectedDigest)
      throw new ToolRuntimeError(
        "BRANCH_EXPORT_PREVIEW_EXPIRED",
        "导出预览已失效，请刷新预览后重试"
      );
    return entry;
  }
  private reserve(input: BranchSaveCommand) {
    const entry = this.frozen(input);
    if (entry.released && !entry.reservation)
      throw new ToolRuntimeError(
        "BRANCH_EXPORT_PREVIEW_EXPIRED",
        "导出预览已关闭，请重新预览"
      );
    if (entry.reservation && entry.reservation.id !== input.handoffId)
      throw new ToolRuntimeError(
        "BRANCH_EXPORT_BUSY",
        "此预览正在保存，请等待导出结果"
      );
    entry.reservation ??= {
      id: input.handoffId,
      expires: Date.now() + TTL,
      running: false,
    };
    return entry;
  }
  private async savedAgent(ref?: SessionReference) {
    if (!ref) return null;
    const saved = await this.ports.getAgent(ref.id);
    if (!saved || saved.repositoryRevision !== ref.expectedRevision)
      throw new ToolRuntimeError(
        "AGENT_VERSION_CONFLICT",
        "所选 Agent 已更新，请重新加载后预览"
      );
    return saved;
  }
  private async checkSources(command: BranchPreviewCommand) {
    const [saved] = await this.sessions.exportSessions([command.session]);
    const preset = await this.savedAgent(command.presetAgent);
    await this.savedAgent(command.contextAgent);
    return { saved, preset };
  }
  private async render(
    input: BranchPreviewCommand,
    signal: AbortSignal
  ): Promise<JsonValue> {
    const { saved, preset } = await this.checkSources(input);
    signal.throwIfAborted();
    const path = [],
      seen = new Set<string>();
    for (let id: string | null = input.nodeId; id !== null;) {
      const node: ChatMessageNode | undefined = saved.detail.nodes[id];
      if (!node || seen.has(id))
        throw new ToolRuntimeError(
          "SESSION_NODE_NOT_FOUND",
          "消息路径已变化，请重新选择消息"
        );
      seen.add(id);
      path.push(node);
      id = node.parentId;
    }
    if (!seen.has(saved.detail.rootNodeId))
      throw new ToolRuntimeError(
        "SESSION_NODE_NOT_FOUND",
        "消息路径已变化，请重新选择消息"
      );
    if (
      input.options.useContextPipeline &&
      input.format !== "raw" &&
      !input.contextAgent
    ) {
      const id =
        saved.detail.nodes[input.nodeId].metadata?.agentId ||
        saved.index.displayAgentId;
      if (id) {
        const agent = await this.ports.getAgent(id);
        if (!agent?.repositoryRevision)
          throw new ToolRuntimeError(
            "AGENT_VERSION_CONFLICT",
            "Agent 已变化，请重新加载后预览"
          );
        input.contextAgent = { id, expectedRevision: agent.repositoryRevision };
      }
    }
    const [profiles, agents, users] = await Promise.all([
      input.format === "raw" ||
      input.options.useContextPipeline ||
      input.options.includeModelInfo === false
        ? []
        : this.ports.profiles(),
      Promise.all(
        [
          ...new Set(
            (input.format === "markdown" &&
            !input.options.useContextPipeline &&
            input.options.includeAgentInfo !== false
              ? path
              : []
            )
              .map((n) => n.metadata?.agentId)
              .filter((id): id is string => !!id)
          ),
        ].map((id) => this.ports.getAgent(id))
      ),
      Promise.all(
        [
          ...new Set(
            (input.format === "markdown" &&
            !input.options.useContextPipeline &&
            input.options.includeUserProfile !== false
              ? path
              : []
            )
              .map((n) => n.metadata?.userProfileId)
              .filter((id): id is string => !!id)
          ),
        ].map((id) => this.ports.getUser(id))
      ),
    ]);
    signal.throwIfAborted();
    const pipeline =
      input.options.useContextPipeline && input.format !== "raw"
        ? await this.ports.preview(
            {
              requestId: randomUUID(),
              sessionId: input.session.id,
              expectedSessionRevision: input.session.expectedRevision,
              targetNodeId: input.nodeId,
              ...(input.contextAgent ? { agent: input.contextAgent } : {}),
            },
            signal
          )
        : null;
    signal.throwIfAborted();
    const reader = createBranchReader({
      signal,
      maxBytes: MAX_BYTES,
      now: () => new Date(input.exportedAt),
      formatDateTime: (value, pattern) =>
        formatInTimeZone(value, input.timezone, pattern),
      getProfileById: (id) => profiles.find((p) => p.id === id),
      getUserById: (id) => users.find((u) => u?.id === id) ?? undefined,
      getAgentById: (id) => agents.find((a) => a?.id === id) ?? undefined,
      readAttachmentText: async (assets, modelId, profileId) => {
        const ids = [...new Set(assets.map((a) => a.id))];
        const texts: ChatAttachmentTextResult["texts"] = [];
        let bytes = 0;
        for (let i = 0; i < ids.length; i += 128) {
          signal.throwIfAborted();
          const result = await this.ports.readAttachments(
            {
              requestId: randomUUID(),
              assetIds: ids.slice(i, i + 128),
              purpose: "export",
              ...(modelId ? { modelId } : {}),
              ...(profileId ? { profileId } : {}),
            },
            signal
          );
          for (const text of result.texts) {
            bytes += Buffer.byteLength(text.content);
            if (bytes > MAX_BYTES)
              throw new ToolRuntimeError(
                "BRANCH_EXPORT_TOO_LARGE",
                "分支导出超过 64 MiB，请缩小范围"
              );
            texts.push(text);
          }
        }
        signal.throwIfAborted();
        return texts;
      },
    });
    const options = {
      ...input.options,
      signal,
      processedMessages: pipeline?.finalMessages ?? [],
    };
    const presets =
      preset?.presetMessages?.filter(
        (m) => m.isEnabled !== false && m.type !== "chat_history"
      ) ?? [];
    let content: string;
    if (input.format === "raw")
      content = reader.exportBranchAsRaw(
        saved.index,
        saved.detail,
        input.nodeId,
        options
      );
    else if (input.format === "json")
      content = JSON.stringify(
        await reader.exportBranchAsJson(
          saved.index,
          saved.detail,
          input.nodeId,
          !!input.options.includePreset,
          presets,
          options
        ),
        null,
        2
      );
    else
      content = await reader.exportBranchAsMarkdown(
        saved.index,
        saved.detail,
        input.nodeId,
        !!input.options.includePreset,
        presets,
        options
      );
    signal.throwIfAborted();
    const bytes = Buffer.byteLength(content);
    if (bytes > MAX_BYTES)
      throw new ToolRuntimeError(
        "BRANCH_EXPORT_TOO_LARGE",
        "分支导出超过 64 MiB，请缩小范围"
      );
    await this.checkSources(input);
    signal.throwIfAborted();
    this.prune();
    let total = [...this.cache.values()].reduce((n, e) => n + e.bytes, 0);
    for (const [id, entry] of this.cache) {
      if (this.cache.size < 8 && total + bytes <= CACHE_BYTES) break;
      if (!entry.reservation) {
        this.cache.delete(id);
        total -= entry.bytes;
      }
    }
    if (this.cache.size >= 8 || total + bytes > CACHE_BYTES)
      throw new ToolRuntimeError(
        "BRANCH_EXPORT_BUSY",
        "正在保存的导出较多，请稍后刷新预览"
      );
    const previewId = randomUUID(),
      digest = createHash("sha256").update(content).digest("hex");
    this.cache.set(previewId, {
      command: input,
      content,
      digest,
      bytes,
      expires: Date.now() + TTL,
      released: false,
    });
    return { previewId, content, digest };
  }
  private async preview(
    input: BranchPreviewCommand,
    context: ToolCallContext
  ): Promise<JsonValue> {
    if (this.stopping)
      throw new ToolRuntimeError("RUNTIME_STOPPED", "导出服务正在退出");
    if (this.active.has(input.requestId) || this.active.size >= 2)
      throw new ToolRuntimeError(
        "BRANCH_EXPORT_BUSY",
        "正在生成的预览较多，请稍后重试"
      );
    const abort = new AbortController();
    const cancel = () => abort.abort(context.signal.reason);
    context.signal.addEventListener("abort", cancel, { once: true });
    if (context.signal.aborted) cancel();
    const owner = this.render(input, abort.signal).finally(() => {
      context.signal.removeEventListener("abort", cancel);
      this.active.delete(input.requestId);
    });
    this.active.set(input.requestId, { abort, owner });
    return owner;
  }
  private release(requestId: string) {
    this.active
      .get(requestId)
      ?.abort.abort(
        new ToolRuntimeError("BRANCH_EXPORT_CANCELED", "导出预览已取消")
      );
    for (const entry of this.cache.values())
      if (entry.command.requestId === requestId) entry.released = true;
    this.prune();
  }
  tool(): ToolService {
    return {
      id: BRANCH_EXPORT_TOOL,
      name: "分支导出",
      initialize: () => {
        this.janitor = setInterval(() => this.prune(), 30000);
        this.janitor.unref();
      },
      dispose: async () => {
        this.stopping = true;
        clearInterval(this.janitor);
        for (const job of this.active.values())
          job.abort.abort(
            new ToolRuntimeError("RUNTIME_STOPPED", "导出服务正在退出")
          );
        await Promise.allSettled(
          [...this.active.values()].map((job) => job.owner)
        );
        this.cache.clear();
      },
      methods: (["preview", "save", "release"] as const).map<ToolMethod>(
        (method) => ({
          ...(method !== "save" ? { kind: "query" as const } : {}),
          completionBound: true,
          timeoutMs: 120000,
          // Reserve before the accepted receipt is committed. Closing the dialog can then only release unaccepted previews.
          summarizeRequest: (args) => {
            if (method === "save") this.reserve(saveCommand(args));
            return null;
          },
          metadata: {
            name: method,
            displayName:
              method === "preview"
                ? "预览分支导出"
                : method === "save"
                  ? "导出分支"
                  : "关闭导出预览",
            parameters: [],
            returnType: "object",
            agentCallable: false,
          },
          invoke: async (args, context): Promise<JsonValue> => {
            try {
              if (method === "preview")
                return await this.preview(previewCommand(args), context);
              if (method === "release") {
                assertArguments(args);
                if (Object.keys(args).some((k) => k !== "requestId")) invalid();
                this.release(identity(args.requestId));
                return null;
              }
              const input = saveCommand(args),
                entry = this.reserve(input);
              if (entry.reservation!.running)
                throw new ToolRuntimeError(
                  "BRANCH_EXPORT_BUSY",
                  "此预览正在保存，请等待导出结果"
                );
              entry.reservation!.running = true;
              try {
                const output = await prepareSelectedFile(
                  this.root,
                  input.destination,
                  MAX_BYTES,
                  context,
                  this.journals
                );
                context.signal.throwIfAborted();
                await this.checkSources(entry.command);
                context.signal.throwIfAborted();
                context.reportProgress("正在保存分支导出", 0.8);
                await output.publish(Buffer.from(entry.content, "utf8"));
                context.reportProgress("分支导出完成", 1);
                return { path: output.destination, bytes: entry.bytes };
              } finally {
                entry.reservation = undefined;
                this.prune();
              }
            } catch (error) {
              if (
                error instanceof SessionRepositoryError ||
                error instanceof ChatContextError ||
                error instanceof ContextDependencyError
              )
                throw new ToolRuntimeError(error.code, error.message);
              throw error;
            }
          },
        })
      ),
    };
  }
}
