// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import {
  validateAgentDocument,
  AgentRepositoryError,
  type AgentRepository,
} from "./repository";
import type { ImageLibraries } from "./image-libraries";
import type { AgentPrivateAssets } from "./private-assets";
import {
  validateWorldbookContent,
  WorldbooksError,
  type WorldbooksRepository,
} from "../worldbooks/repository";
import {
  ToolRuntimeError,
  ToolRecoveryError,
  type ToolCallContext,
  type ToolService,
  assertArguments,
} from "../tools/types";
import type { JsonValue } from "../../shared/runtime/tools";
import {
  AGENT_IMPORT_TOOL,
  type AgentImportEntry,
  type AgentImportResult,
} from "../../shared/runtime/agent-imports";
import {
  AGENT_ASSET_MAX_BYTES,
  type AgentAssetSource,
} from "../../shared/runtime/agent-assets";
import { isAgentId } from "../../shared/agents/identity";
import type { ChatAgent } from "../../shared/agents/types";
import { readAgentSchemaVersion } from "../../shared/agents/agent-schema";
import {
  agentAssetIdentity,
  clearExchangeMetadata,
} from "../../shared/agents/exchange-policy";
import {
  readAgentAssetExchange,
  type AgentAssetExchangeMetadata,
} from "../../shared/agents/exchange-format";
import { importModuleConfig } from "../../shared/agents/module-contributions";
import { applyAgentResourceChanges } from "../../shared/agents/resource-references";
import { normalizeWorldbook } from "../../shared/worldbooks/import";
import type { STWorldbook } from "../../shared/worldbook/types";
import {
  prepareAgentAssetRestore,
  validateAgentRestoreInput,
} from "./asset-restore";
import {
  sanitizeImportedAgent,
  mergeAgentUpgrade,
  importedCategory,
  remapImportedAssetReferences,
  type ImportedAssetNamespace,
} from "./import-config";
function invalid(message = "智能体导入参数无效，请重新选择导入包"): never {
  throw new ToolRuntimeError("AGENT_IMPORT_INVALID", message);
}
const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 2048);
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function validate(value: unknown): {
  source: AgentAssetSource;
  entries: AgentImportEntry[];
  size: number;
} {
  assertArguments(value);
  if (
    Object.keys(value).some((k) => !["source", "entries"].includes(k)) ||
    !value.source ||
    typeof value.source !== "object" ||
    Array.isArray(value.source) ||
    value.source.kind !== "path" ||
    typeof value.source.path !== "string" ||
    Object.keys(value.source).some((key) => !["kind", "path"].includes(key))
  )
    invalid();
  return {
    source: value.source as unknown as AgentAssetSource,
    ...validateEntries(value.entries, value.source),
  };
}
function validateEntries(entries: unknown, source?: unknown) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 128)
    invalid();
  if (Buffer.byteLength(JSON.stringify({ source, entries })) > 16 * 1024 * 1024)
    invalid("导入配置与世界书总量需在 16 MiB 以内");
  let size = 0;
  const targets = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) invalid();
    const e = entry as unknown as AgentImportEntry;
    if (
      Object.keys(e).some(
        (k) =>
          ![
            "mode",
            "config",
            "target",
            "name",
            "profileId",
            "modelId",
            "worldbooks",
            "files",
          ].includes(k)
      ) ||
      !["create", "update", "merge", "overwrite"].includes(e.mode) ||
      !Array.isArray(e.worldbooks) ||
      e.worldbooks.length > 512
    )
      invalid();
    validateAgentRestoreInput(e.config, e.files);
    if (e.mode === "create") {
      if (e.target !== undefined) invalid();
    } else {
      if (
        !e.target ||
        !isAgentId(e.target.id) ||
        !Number.isSafeInteger(e.target.revision) ||
        e.target.revision < 1 ||
        targets.has(e.target.id) ||
        Object.keys(e.target).some((k) => !["id", "revision"].includes(k))
      )
        invalid("请选择当前版本的智能体后重新导入");
      targets.add(e.target.id);
    }
    const inherit =
      (e.config as Partial<ChatAgent>).subAgentConfig?.modelBindingMode ===
      "inherit_caller";
    for (const key of ["name", "profileId", "modelId"] as const) {
      if (inherit && key !== "name" && (e[key] === "" || e[key] === undefined))
        continue;
      if (
        (e.mode === "create" || e.mode === "update" || e[key] !== undefined) &&
        (typeof e[key] !== "string" || !e[key]!.trim() || e[key]!.length > 512)
      )
        invalid();
    }
    for (const book of e.worldbooks)
      if (
        !book ||
        typeof book !== "object" ||
        Array.isArray(book) ||
        typeof book.normalize !== "boolean" ||
        (book.name !== undefined &&
          (typeof book.name !== "string" ||
            !book.name.trim() ||
            book.name.length > 512)) ||
        !book.content ||
        typeof book.content !== "object" ||
        Array.isArray(book.content) ||
        Object.keys(book).some(
          (k) => !["name", "content", "normalize"].includes(k)
        )
      )
        invalid();
    size += e.files.reduce((total, file) => total + file.size, 0);
    if (size > AGENT_ASSET_MAX_BYTES) invalid("导入资源总量需在 256 MiB 以内");
  }
  return {
    entries: entries as AgentImportEntry[],
    size,
  };
}
function importedModelBinding(
  entry: AgentImportEntry,
  config: Partial<ChatAgent>,
  current: ChatAgent | null
): Pick<ChatAgent, "profileId" | "modelId"> {
  // Inherited sub-agents intentionally carry empty bindings.
  const inherited =
    config.subAgentConfig?.modelBindingMode === "inherit_caller";
  if (inherited && !entry.modelId && !config.modelId)
    return { profileId: "", modelId: "" };
  const supplied = (value: string | undefined) =>
    !inherited && typeof value === "string" && !value.trim()
      ? undefined
      : value;
  return {
    profileId: (entry.profileId ??
      supplied(config.profileId) ??
      current?.profileId)!,
    modelId: (entry.modelId ?? supplied(config.modelId) ?? current?.modelId)!,
  };
}
interface Plan {
  entry: AgentImportEntry;
  id: string;
  current: ChatAgent | null;
  // Restore only the incoming slots, never an unrelated file belonging to the target.
  config: Partial<ChatAgent>;
  document: ChatAgent;
  exchange: AgentAssetExchangeMetadata;
  assetEntries: Map<string, string | null>;
  books: { name: string; content: STWorldbook }[];
  start: number;
  size: number;
}
/** Owns accepted batch execution through resource publication, worldbook resolution and durable Agent saves. */
export class AgentImports {
  private active = 0;
  constructor(
    private agents: AgentRepository,
    private assets: AgentPrivateAssets,
    private worldbooks: Pick<WorldbooksRepository, "importMany"> | undefined,
    private listLibraryIdentities: ImageLibraries["identities"] = () =>
      agents.listAssetIdentities()
  ) {}
  private async plan(
    entries: AgentImportEntry[],
    bytes: Uint8Array,
    signal: AbortSignal
  ): Promise<Plan[]> {
    const result: Plan[] = [];
    let start = 0;
    for (const entry of entries) {
      signal.throwIfAborted();
      const current = entry.target
        ? await this.agents.get(entry.target.id)
        : null;
      if (entry.target && current?.repositoryRevision !== entry.target.revision)
        throw new ToolRuntimeError(
          "AGENT_REVISION_CONFLICT",
          "智能体已在其他窗口更新，请重新加载后导入"
        );
      const id = current?.id ?? "agent-" + randomUUID();
      const config = json(entry.config) as Partial<ChatAgent> &
        Record<string, unknown>;
      readAgentSchemaVersion(config);
      const exchange = readAgentAssetExchange(config);
      clearExchangeMetadata(config);
      // 外部包的 CSS 能加载远端资源、遮挡控件。保留作者源码，由用户在外观页确认启用。
      if (config.chatAppearance)
        config.chatAppearance = { ...config.chatAppearance, disabled: true };
      // 包内条目属于来源角色；确认与目标角色的本地素材相同时再沿用本地身份。
      const oldEntryIds = config.assets?.map((asset) => asset.entryId);
      for (const asset of config.assets ?? []) asset.entryId = randomUUID();
      if (config.moduleConfig)
        config.moduleConfig = importModuleConfig(
          config.moduleConfig,
          current?.moduleConfig
        );
      for (const key of [
        "id",
        "repositoryRevision",
        "presetOrigin",
        "assetCollection",
        "assetLibraries",
        "shortId",
        "assetNamespace",
        "assetDependencies",
        "assetImageAccess",
        "createdAt",
        "lastUsedAt",
        "customId",
        "knowledgeConfig",
        "knowledgeSettings",
        "knowledgeBaseConfig",
      ])
        delete config[key];
      if (entry.mode === "merge") {
        delete config.icon;
        delete config.avatarHistory;
      }
      const name =
        entry.name ??
        config.displayName ??
        config.name ??
        current?.name ??
        "智能体";
      const books = entry.worldbooks.map((b) => {
        const content = json(
          b.normalize ? normalizeWorldbook(b.content) : b.content
        ) as STWorldbook;
        validateWorldbookContent(content);
        const bookName = b.name || content.metadata?.name || name + " 的世界书";
        if (
          typeof bookName !== "string" ||
          !bookName.trim() ||
          bookName.length > 512
        )
          invalid("世界书名称需为 1 至 512 个字符");
        return { name: bookName, content };
      });
      if (books.length && !this.worldbooks)
        throw new ToolRuntimeError(
          "AGENT_IMPORT_UNAVAILABLE",
          "世界书服务暂未就绪，请稍后重试"
        );
      const size = entry.files.reduce((n, file) => n + file.size, 0);
      // Apply defaults and group policy once, before publishing any resources.
      const raw =
        entry.mode === "update"
          ? { ...current, ...sanitizeImportedAgent(config) }
          : config;
      const draft =
        entry.mode === "merge"
          ? mergeAgentUpgrade(current!, config)
          : {
              ...raw,
              id,
              name:
                entry.mode === "update"
                  ? current!.name
                  : (entry.name ?? config.name ?? current?.name ?? name),
              ...importedModelBinding(entry, config, current),
              createdAt: current?.createdAt ?? new Date().toISOString(),
              ...(current?.lastUsedAt
                ? { lastUsedAt: current.lastUsedAt }
                : {}),
              category: importedCategory(config.category),
              worldbookIds: [],
            };
      const document = validateAgentDocument(sanitizeImportedAgent(draft), id);
      if (current?.assetLibraries !== undefined)
        document.assetLibraries = current.assetLibraries;
      if (current && config.assets) {
        // Resolve reused local entries before any member can save an incoming reference.
        const { bySlot } = prepareAgentAssetRestore(
          config,
          entry.files,
          bytes.subarray(start, start + size),
          id,
          "assets/import-preview"
        );
        await this.assets.relinkImportedAssets(
          current,
          document.assets,
          bySlot,
          signal
        );
      }
      const assetEntries = new Map<string, string | null>();
      for (const [index, previous] of (oldEntryIds ?? []).entries()) {
        const next = document.assets?.[index]?.entryId;
        if (typeof previous === "string" && previous && next)
          assetEntries.set(previous, assetEntries.has(previous) ? null : next);
      }
      result.push({
        entry,
        id,
        current,
        config,
        document,
        exchange,
        assetEntries,
        books,
        start,
        size,
      });
      start += size;
    }
    return result;
  }
  /** The approved card is already in memory. Never reopen the source after confirmation. */
  async createFromCard(
    entry: AgentImportEntry,
    avatar: Uint8Array,
    context: ToolCallContext
  ) {
    if (entry.mode !== "create") invalid();
    const command = validateEntries([entry]);
    const result = await this.execute(
      command,
      () => Promise.resolve(avatar),
      context
    );
    return result.saved[0];
  }
  private async execute(
    command: ReturnType<typeof validateEntries>,
    readBytes: () => Promise<Uint8Array>,
    context: ToolCallContext
  ): Promise<AgentImportResult> {
    if (this.active >= 2)
      throw new ToolRuntimeError(
        "AGENT_IMPORT_BUSY",
        "已有导入任务正在处理，请稍后重试"
      );
    this.active++;
    let releaseShortIds: (() => void) | undefined;
    try {
      const bytes = await readBytes();
      if (bytes.length !== command.size) invalid("资源内容与清单长度不一致");
      const plans = await this.plan(command.entries, bytes, context.signal);
      const creates = new Map(
        plans
          .filter((plan) => !plan.current)
          .map(({ id, exchange }) => [id, exchange.assetNamespace?.shortId])
      );
      const reserved = await this.agents.reserveImportShortIds(creates);
      releaseShortIds = reserved.release;
      const members = new Map<string, ImportedAssetNamespace | null>();
      const destinations = plans.map((plan) => {
        const shortId = plan.current?.shortId ?? reserved.shortIds.get(plan.id);
        const target = {
          ...agentAssetIdentity({ ...plan.document, shortId }),
          entries: plan.assetEntries,
        };
        const origin = plan.exchange.assetNamespace?.agentId;
        if (origin) members.set(origin, members.has(origin) ? null : target);
        return target;
      });
      const local = new Map(
        (await this.listLibraryIdentities()).map((library) => [
          library.id,
          agentAssetIdentity(library),
        ])
      );
      const references = plans.map((plan, index) =>
        remapImportedAssetReferences(
          plan.document,
          plan.config,
          plan.exchange,
          destinations[index],
          members,
          local
        )
      );
      const result: AgentImportResult = {
        saved: [],
        failed: [],
        pending: plans.map((plan, index) => ({
          index,
          name: (
            plan.entry.name ??
            plan.config.displayName ??
            plan.config.name ??
            plan.current?.name ??
            "智能体"
          ).slice(0, 512),
        })),
      };
      let recovery: ToolRecoveryError | undefined;
      for (const [index, plan] of plans.entries()) {
        result.pending.shift();
        const { entry, id, current } = plan;
        let directory: string | null = null,
          createdBooks: string[] = [];
        const name = (
          entry.name ??
          plan.config.displayName ??
          plan.config.name ??
          current?.name ??
          "智能体"
        ).slice(0, 512);
        try {
          context.signal.throwIfAborted();
          const restored = await this.assets.restoreBytes(
            id,
            plan.config,
            entry.files,
            bytes.subarray(plan.start, plan.start + plan.size),
            context
          );
          directory = restored.directory;
          const agent = applyAgentResourceChanges(
            plan.document,
            restored.changes
          );
          if (
            current &&
            plan.config.icon &&
            !restored.changes.some(({ slot }) => slot === "icon")
          )
            await this.assets.relinkAvatar(current, agent, context.signal);
          context.signal.throwIfAborted();
          const books = plan.books.length
            ? await this.worldbooks!.importMany(randomUUID(), plan.books)
            : { ids: [], created: [] };
          createdBooks = books.created;
          context.signal.throwIfAborted();
          agent.worldbookIds = [
            ...new Set([...(agent.worldbookIds ?? []), ...books.ids]),
          ];
          // Repository CAS and external-editor checks remain the durable acceptance boundary.
          const receipt = await this.agents.save(
            {
              operationId: randomUUID(),
              expectedRevision: current?.repositoryRevision ?? null,
              agent: json(agent),
            },
            references[index]
          );
          result.saved.push({
            index,
            id,
            name: agent.name,
            revision: receipt.revision,
            directory,
            worldbookIds: createdBooks,
          });
          context.reportProgress(
            "已保存智能体",
            (index + 1) / plans.length,
            json(result) as unknown as JsonValue
          );
          context.signal.throwIfAborted();
        } catch (error) {
          if (error instanceof ToolRecoveryError) recovery = error;
          if (!result.saved.some((saved) => saved.index === index))
            result.failed.push({
              index,
              id,
              name,
              message: message(error),
              directory,
              worldbookIds: createdBooks,
            });
          if (context.signal.aborted || recovery) break;
        }
      }
      if (context.signal.aborted || result.failed.length) {
        const details = {
          ...json(result),
          ...(recovery ? { recovery: recovery.details ?? null } : {}),
        } as unknown as JsonValue;
        if (
          result.saved.length ||
          result.failed.some((f) => f.directory || f.worldbookIds?.length) ||
          recovery
        )
          throw new ToolRecoveryError(
            recovery?.code ?? "AGENT_IMPORT_PARTIAL",
            "导入任务已结束，请查看完成项与保留资源后继续处理",
            details
          );
        context.signal.throwIfAborted();
        throw new ToolRuntimeError(
          "AGENT_IMPORT_FAILED",
          result.failed.map((f) => f.name + "：" + f.message).join("；"),
          details
        );
      }
      return result;
    } catch (error) {
      if (
        error instanceof AgentRepositoryError ||
        error instanceof WorldbooksError
      )
        throw new ToolRuntimeError(error.code, error.message);
      throw error;
    } finally {
      releaseShortIds?.();
      this.active--;
    }
  }
  tool(): ToolService {
    return {
      id: AGENT_IMPORT_TOOL,
      name: "智能体导入",
      methods: [
        {
          timeoutPolicy: "domain" as const,
          completionBound: true,
          summarizeRequest: () => null,
          reserveRequest: (args, taskId) =>
            this.assets.reserveSource(args.source, taskId),
          metadata: {
            name: "import",
            displayName: "导入智能体",
            parameters: [],
            returnType: "object",
            agentCallable: false,
          },
          invoke: async (args, context) => {
            const command = validate(args);
            const result = await this.execute(
              command,
              () => this.assets.readSource(command.source, context),
              context
            );
            return json(result) as unknown as JsonValue;
          },
        },
      ],
    };
  }
}
