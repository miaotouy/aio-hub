// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { sheetRequest, type SheetRequest } from "../../shared/sticker-sheet";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { staticSvg } from "../../background-runtime/assets/asset-mime";
import { lookup } from "mime-types";
import {
  createNewAgentToolConfig,
  type ChatAgent,
  type AgentAsset,
} from "../../shared/agents/types";
import { textMessageParts } from "../../shared/chat/content";
import {
  buildAgentAssetRef,
  buildLibraryAssetRef,
} from "../../shared/agents/asset-refs";
import { isAgentShortId } from "../../shared/agents/exchange-format";
import {
  appendAgentAssets,
  copyAgentAssets,
  readAssetImage,
} from "./asset-write";
import { AGENT_ASSET_MAX_BYTES } from "../../shared/runtime/agent-assets";
import type {
  JsonValue,
  ToolArguments,
  ToolParameter,
} from "../../shared/runtime/tools";
import { characterCardMethods, type CardPorts } from "./character-card";
import { assertChatMedia } from "../file-operator/inspect-media";
import type { MediaAgentPorts } from "../media-generation/tool";
import type { BackendToolRegistry } from "../tools/registry";
import {
  assertArguments,
  ToolRecoveryError,
  ToolRuntimeError,
  type ToolCallContext,
  type ToolMethod,
  type ToolService,
} from "../tools/types";
import type { AgentPrivateAssets } from "./private-assets";
import { sanitizeImportedAgent } from "./import-config";

export const AGENT_MANAGEMENT_TOOL_ID = "agent-manager";
interface Ports extends CardPorts {
  splitSheet?: (
    bytes: Uint8Array,
    request: SheetRequest,
    signal: AbortSignal
  ) => Promise<Uint8Array[]>;
  assets: AgentPrivateAssets;
  registry: BackendToolRegistry;
  readImage?: MediaAgentPorts["readReferenceImage"];
}
const json = (value: object): JsonValue => JSON.parse(JSON.stringify(value));
function invalid(message: string): never {
  throw new ToolRuntimeError("INVALID_ARGUMENTS", message);
}
function text(value: JsonValue | undefined, name: string): string {
  if (typeof value !== "string" || !value.trim()) invalid(`请提供 ${name}`);
  return value as string;
}
function merge(base: ToolArguments, patch: ToolArguments): ToolArguments {
  return {
    ...base,
    ...Object.fromEntries(
      Object.entries(patch).map(([key, value]) => {
        const previous = base[key];
        return [
          key,
          value &&
          typeof value === "object" &&
          !Array.isArray(value) &&
          previous &&
          typeof previous === "object" &&
          !Array.isArray(previous)
            ? merge(previous, value)
            : value,
        ];
      })
    ),
  };
}
function config(value: JsonValue | undefined): ToolArguments {
  const result = value ?? {};
  assertArguments(result);
  if ("assetLibraries" in result)
    invalid("请由用户在角色设置中授权读取其他角色的素材库");
  if (
    [
      "id",
      "shortId",
      "assetNamespace",
      "assetDependencies",
      "createdAt",
      "lastUsedAt",
      "repositoryRevision",
      "presetOrigin",
    ].some((key) => key in result)
  )
    invalid(
      "config 仅填写角色配置，身份、模板来源、创建时间和保存版本由系统维护"
    );
  return result;
}
const field = (
  name: string,
  type: string,
  description: string,
  required = false
): ToolParameter => ({ name, type, description, required });
const identity = field(
  "agent_id",
  "string",
  "角色完整 id 或素材列表中的角色短 ID（shortId）。可用 list_agents 查询两者",
  true
);
const revision = field(
  "expected_revision",
  "number",
  "get_agent 返回的 repositoryRevision；版本变化时重新读取并合并",
  true
);
const configField = field(
  "config",
  "object",
  "ChatAgent 配置。对象按字段递归合并，数组整体替换。支持 name、displayName、description、profileId、modelId、parameters、presetMessages、greetings、toolCallConfig、moduleConfig、extensionConfig、subAgentConfig、assetGroups、chatAppearance 等。外观示例 chatAppearance: {activeId:'night',profiles:[{id:'night',name:'夜读',layers:[{id:'moon',name:'月',slot:'input.top',source:'aio-asset:/default/月',variants:{readingHistory:{visible:false}}}],css:'.chat-topbar { opacity: .95 }'}]}。可先将 chatAppearance 写入工作区 JSON，用 render_preview 的 appearance 模式试摆。详见 docs/design/chat-appearance.md。技能绑定使用 toolCallConfig.skillAccess。先用 get_agent 查看当前结构。"
);
const promptFields = [
  field(
    "system_prompt",
    "string",
    "角色系统提示词；自动维护一条独立预设消息，空字符串清除该消息"
  ),
  field(
    "greeting",
    "string",
    '默认开场白，按聊天正文原样保存，可混排 Markdown、HTML、CSS 和聊天组件。插图用素材清单或回执里的地址，例如 <img src="aio-asset:/default/林间" alt="林间"> 或 ![林间](aio-asset:/default/林间)。单写 [素材地址] 只显示文字。空字符串清除默认开场白。'
  ),
  field(
    "greeting_file",
    "string",
    '与 greeting 二选一。把当前会话工作区的 UTF-8 原稿复制为默认开场白，填 scene/opening.md 或 workspace:scene/opening.md。可用 write 或 JS 编排写稿，在脚本外直接调用 render_preview({path:"scene/opening.md",mode:"message"}) 看图，定稿后传同一路径。只复制正文。为其他角色配图时，使用带目标短码的素材地址，预览需有对应素材库的读取权限。'
  ),
];

/** Agent-facing composition over the same repository and private files as the hall. */
export function createAgentManagementTool(ports: Ports): ToolService {
  const { agents } = ports;
  async function get(args: ToolArguments) {
    const ref = text(args.agent_id, "agent_id");
    let id = ref;
    if (isAgentShortId(ref)) {
      const matches = (await agents.listAssetIdentities()).filter(
        (role) => role.id === ref || role.shortId === ref
      );
      if (matches.length > 1)
        invalid("该 ID 对应多个角色，请用 list_agents 核对后改用另一列 ID");
      id = matches[0]?.id ?? ref;
    }
    const agent = await agents.get(id);
    if (!agent)
      throw new ToolRuntimeError(
        "AGENT_NOT_FOUND",
        "未找到角色，请用 list_agents 核对角色 id 或 shortId"
      );
    return agent;
  }
  async function current(args: ToolArguments) {
    const agent = await get(args);
    if (
      !Number.isSafeInteger(args.expected_revision) ||
      args.expected_revision !== agent.repositoryRevision
    )
      throw new ToolRuntimeError(
        "AGENT_REVISION_CONFLICT",
        "角色已更新，请调用 get_agent 读取当前配置后合并修改"
      );
    return agent;
  }
  async function compose(
    source: Partial<ChatAgent>,
    patch: ToolArguments,
    args: ToolArguments,
    context: ToolCallContext
  ): Promise<ChatAgent> {
    const agent = sanitizeImportedAgent(
      merge(json(source) as ToolArguments, patch)
    );
    if (args.system_prompt !== undefined) {
      if (typeof args.system_prompt !== "string")
        invalid("system_prompt 需要字符串");
      agent.presetMessages = (agent.presetMessages ?? []).filter(
        (message) => message.id !== "agent-system-prompt"
      );
      if (args.system_prompt)
        agent.presetMessages.unshift({
          id: "agent-system-prompt",
          parentId: null,
          childrenIds: [],
          role: "system",
          status: "complete",
          isEnabled: true,
          content: textMessageParts(args.system_prompt),
        });
    }
    if (args.greeting !== undefined && args.greeting_file !== undefined)
      invalid("greeting 和 greeting_file 请选择一项");
    const greeting =
      args.greeting_file === undefined
        ? args.greeting
        : await ports.files.readWorkspaceText(
            text(args.greeting_file, "greeting_file"),
            context
          );
    if (greeting !== undefined) {
      if (typeof greeting !== "string") invalid("greeting 需要字符串");
      agent.greetings = (agent.greetings ?? []).filter(
        (entry) => entry.id !== "agent-greeting"
      );
      if (greeting) {
        agent.greetings.unshift({
          id: "agent-greeting",
          role: "assistant",
          content: greeting,
        });
        agent.defaultGreetingId = "agent-greeting";
      } else if (agent.defaultGreetingId === "agent-greeting")
        delete agent.defaultGreetingId;
    }
    return agent;
  }
  async function binding(agent: ChatAgent, context: ToolCallContext) {
    if (
      agent.subAgentConfig?.enabled &&
      agent.subAgentConfig.modelBindingMode === "inherit_caller"
    )
      return;
    const profiles = await ports.profiles(context.signal);
    if (
      !profiles.some(
        (profile) =>
          profile.id === agent.profileId &&
          profile.models.some((model) => model.id === agent.modelId)
      )
    )
      throw new ToolRuntimeError(
        "AGENT_MODEL_UNAVAILABLE",
        "请选择 list_models 返回的渠道和模型，或为子智能体设置 inherit_caller"
      );
  }
  async function save(
    agent: ChatAgent,
    expected: number | null,
    context: ToolCallContext
  ) {
    context.signal.throwIfAborted();
    const receipt = await agents.save({
      agent,
      expectedRevision: expected,
      operationId: `agent-tool-${context.taskId}`,
    });
    return {
      agent: json({
        ...agent,
        shortId: receipt.shortId,
        repositoryRevision: receipt.revision,
      }),
      revision: receipt.revision,
    };
  }
  async function confirmToolConfig(
    agent: ChatAgent,
    patch: ToolArguments,
    context: ToolCallContext
  ) {
    // Preserve the existing management service's independent confirmation for tool permissions.
    if (context.agent && patch.toolCallConfig !== undefined)
      await context.requestApproval(
        {
          kind: "permission",
          title: "配置角色工具权限",
          details: {
            角色: agent.displayName || agent.name,
            工具配置: json(agent.toolCallConfig!),
          },
        },
        context.signal,
        true
      );
  }
  const method = (
    name: string,
    displayName: string,
    description: string,
    parameters: ToolParameter[],
    invoke: ToolMethod["invoke"],
    query = false
  ): ToolMethod => ({
    ...(query ? { kind: "query" as const } : { completionBound: true }),
    metadata: {
      name,
      nativeDirectory: {
        group: "agent-manager",
        keywords: ["智能体", "角色卡", "人设", "制作角色"],
      },
      displayName,
      description,
      parameters,
      agentCallable: true,
      returnType: "object",
    },
    summarizeRequest: () => null,
    invoke,
  });
  return {
    id: AGENT_MANAGEMENT_TOOL_ID,
    name: "智能体大厅",
    description:
      "查看、解包与导入酒馆角色卡，查询、创建和维护角色，配置模型与工具，将本地文件或当前聊天图片保存为头像和角色素材。",
    methods: [
      ...characterCardMethods(ports),
      method(
        "list_agents",
        "查询角色",
        "返回角色摘要和保存版本；完整配置用 get_agent 查询。",
        [field("query", "string", "按名称、显示名、完整 ID、短 ID 或描述筛选")],
        async (args) => {
          const query =
            typeof args.query === "string"
              ? args.query.toLocaleLowerCase()
              : "";
          const snapshot = await agents.list();
          return {
            agents: snapshot.agents
              .filter(
                (agent) =>
                  !query ||
                  [
                    agent.id,
                    agent.name,
                    agent.displayName,
                    agent.shortId,
                    agent.description,
                  ].some((value) => value?.toLocaleLowerCase().includes(query))
              )
              .map(
                ({
                  id,
                  shortId,
                  name,
                  displayName,
                  description,
                  profileId,
                  modelId,
                  repositoryRevision,
                }) =>
                  json({
                    id,
                    shortId,
                    name,
                    displayName,
                    description,
                    profileId,
                    modelId,
                    repositoryRevision,
                  })
              ),
            issues: json(snapshot.issues),
          };
        },
        true
      ),
      method(
        "get_agent",
        "读取角色配置",
        "返回已保存的完整配置和 repositoryRevision，可用于后续局部修改。",
        [identity],
        async (args) => ({ agent: json(await get(args)) }),
        true
      ),
      method(
        "list_models",
        "查询角色模型",
        "列出可绑定的渠道和模型标识。create_agent 省略绑定时沿用当前调用角色的模型。",
        [],
        async (_args, context) => ({
          profiles: json(await ports.profiles(context.signal)),
        }),
        true
      ),
      method(
        "list_tools",
        "查询工具目录",
        "查询后台已注册的 Agent 工具及方法参数。用 config.toolCallConfig 配置工具开关、方法开关和 toolSettings。",
        [
          field(
            "tool_id",
            "string",
            "指定工具时返回其方法和参数；省略时只列摘要"
          ),
        ],
        async (args, context) => {
          const catalog = await ports.registry.describe(
            undefined,
            context.signal
          );
          return {
            tools: catalog
              .filter(
                (tool) =>
                  (!args.tool_id || tool.id === args.tool_id) &&
                  tool.methods.some((entry) => entry.agentCallable)
              )
              .map((tool) =>
                json({
                  id: tool.id,
                  name: tool.name,
                  description: tool.description,
                  enabled: tool.enabled,
                  ...(args.tool_id
                    ? { settingsFields: tool.settingsFields }
                    : {}),
                  methods: tool.methods
                    .filter((entry) => entry.agentCallable)
                    .map((entry) =>
                      args.tool_id
                        ? entry
                        : { name: entry.name, displayName: entry.displayName }
                    ),
                })
              ),
          };
        },
        true
      ),
      method(
        "create_agent",
        "创建角色",
        "直接创建并保存到大厅。只需 name；模型默认沿用调用角色，其他配置可按需提供。返回完整配置和版本。",
        [
          field("name", "string", "角色名称", true),
          configField,
          ...promptFields,
        ],
        async (args, context) => {
          const patch = config(args.config);
          const caller = context.agent
            ? await agents.get(context.agent.id)
            : null;
          const agent = await compose(
            {
              id: `agent-${randomUUID()}`,
              name: text(args.name, "name"),
              toolCallConfig: createNewAgentToolConfig(),
              createdAt: new Date().toISOString(),
              profileId: caller?.profileId ?? "",
              modelId: caller?.modelId ?? "",
            },
            patch,
            args,
            context
          );
          await binding(agent, context);
          await confirmToolConfig(agent, patch, context);
          return save(agent, null, context);
        }
      ),
      method(
        "update_agent",
        "修改角色",
        "局部修改已保存角色，包括模型、工具绑定、预设消息、开场白与素材分组。先读取当前版本。",
        [identity, revision, configField, ...promptFields],
        async (args, context) => {
          const previous = await current(args);
          const patch = config(args.config);
          const agent = await compose(previous, patch, args, context);
          if (
            agent.profileId !== previous.profileId ||
            agent.modelId !== previous.modelId ||
            agent.subAgentConfig?.enabled !==
              previous.subAgentConfig?.enabled ||
            agent.subAgentConfig?.modelBindingMode !==
              previous.subAgentConfig?.modelBindingMode
          )
            await binding(agent, context);
          await confirmToolConfig(agent, patch, context);
          return save(agent, previous.repositoryRevision!, context);
        }
      ),
      method(
        "add_asset",
        "保存角色素材",
        "将 source_path 本地文件或 asset_id 当前聊天图片复制进角色私有目录，并保存角色配置。as_avatar=true 同时设为头像。插图用回执的 asset_url，切图用 asset_urls。给其他角色存图时，原稿和预览都保留回执中的目标短码，预览需有该组读取权限。",
        [
          identity,
          revision,
          field(
            "source_path",
            "string",
            "本地原始文件的绝对路径，与 asset_id 二选一，沿用文件访问权限"
          ),
          field("asset_id", "string", "当前聊天附件或生成结果中的图片资产 ID"),
          field(
            "handle",
            "string",
            "角色素材标识，省略时自动生成。可用文字、数字、下划线、连字符和非开头的半角点 .，中点 · 仅用于收藏名 name"
          ),
          field("group", "string", "素材分组标识"),
          field("description", "string", "素材描述"),
          field("as_avatar", "boolean", "同时设为角色头像"),
          field(
            "sheet",
            "object",
            '切分 PNG、JPEG 或 WebP 拼图时填写 {rows:3,columns:3,cells:[1,2,5],background:"#ffffff",tolerance:24}。行列各 1–12。cells 可省略，按从左到右、从上到下从 1 编号。省略 background 保留原底色。素材名为 handle_格号，批量切分时请关闭 as_avatar。'
          ),
        ],
        async (args, context) => {
          const previous = await current(args);
          if (!!args.source_path === !!args.asset_id)
            invalid("请提供 source_path 或 asset_id 其中一项");
          for (const key of ["group", "description"])
            if (args[key] !== undefined && typeof args[key] !== "string")
              invalid(`${key} 需要字符串`);
          if (
            args.as_avatar !== undefined &&
            typeof args.as_avatar !== "boolean"
          )
            invalid("as_avatar 需要布尔值");
          const handle =
            args.handle === undefined
              ? `asset-${randomUUID()}`
              : text(args.handle, "handle");
          if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,127}$/u.test(handle))
            invalid(
              "handle 可用字母、数字、中文、下划线、连字符或非开头的半角点 .，最多 128 字符"
            );
          let sheet: SheetRequest | undefined;
          if (args.sheet !== undefined) {
            if (args.as_avatar) invalid("批量切片请关闭 as_avatar");
            try {
              sheet = sheetRequest(args.sheet);
            } catch (error) {
              invalid((error as Error).message);
            }
          }
          const handles = sheet
            ? sheet.cells.map((cell) => handle + "_" + cell)
            : [handle];
          if (handles.some((id) => id.length > 128))
            invalid("素材名称过长，请缩短 handle");
          if (previous.assets?.some((asset) => handles.includes(asset.id)))
            invalid("素材标识已存在，请使用其他 handle");
          let bytes: Uint8Array, filename: string;
          if (args.asset_id !== undefined) {
            const id = text(args.asset_id, "asset_id");
            assertChatMedia([id], context);
            const image = await readAssetImage(
              ports.readImage,
              id,
              context.signal
            );
            bytes = image.bytes;
            filename = `${handle}.${image.ext}`;
          } else {
            const source = text(args.source_path, "source_path");
            bytes = await ports.files.readFileBytes(source, context);
            filename = path.basename(source);
          }
          if (bytes.byteLength > AGENT_ASSET_MAX_BYTES)
            invalid("角色素材需在 256 MiB 以内");
          const { fileTypeFromBuffer } = await import("file-type");
          const detected = await fileTypeFromBuffer(bytes);
          const svg =
            path.extname(filename).toLowerCase() === ".svg" ||
            detected?.mime === "image/svg+xml";
          if (svg && !staticSvg(bytes)) invalid("请选择完整的静态 SVG 图片");
          const mime = svg
            ? "image/svg+xml"
            : detected?.mime || lookup(filename) || "application/octet-stream";
          if (args.as_avatar && !mime.startsWith("image/"))
            invalid("头像需要可识别的图片文件");
          const type: AgentAsset["type"] = mime.startsWith("image/")
            ? "image"
            : mime.startsWith("audio/")
              ? "audio"
              : mime.startsWith("video/")
                ? "video"
                : "file";
          let images = [bytes];
          if (sheet) {
            if (!ports.splitSheet) invalid("当前运行库未提供拼图处理");
            if (
              !detected ||
              !["image/png", "image/jpeg", "image/webp"].includes(detected.mime)
            )
              invalid("切分拼图需要 PNG、JPEG 或 WebP 原图");
            images = await ports.splitSheet(bytes, sheet, context.signal);
          }
          const assets = images.map((data, index): AgentAsset => {
            const id = handles[index],
              file = sheet ? id + ".png" : filename;
            return {
              id,
              filename: file,
              path: file,
              type,
              size: data.byteLength,
              mimeType: sheet ? "image/png" : mime,
              ...(args.group ? { group: args.group as string } : {}),
              ...(args.description
                ? { description: args.description as string }
                : {}),
            };
          });
          const localized = await copyAgentAssets(
            ports.assets,
            previous.id,
            assets,
            sheet ? Buffer.concat(images) : bytes,
            context,
            args.as_avatar === true
          );
          const agent = appendAgentAssets(previous, localized);
          const assetRef = (asset: AgentAsset) =>
            context.agent && context.agent.id !== agent.id && agent.shortId
              ? buildLibraryAssetRef(asset, agent, agent.shortId)
              : buildAgentAssetRef(asset, agent);
          try {
            const saved = await save(
              agent,
              previous.repositoryRevision!,
              context
            );
            return {
              ...saved,
              ...(sheet
                ? {
                    assets: json(localized.assets),
                    asset_urls: localized.assets.map(assetRef),
                  }
                : {
                    asset: json(localized.assets[0]),
                    asset_url: assetRef(localized.assets[0]),
                  }),
            };
          } catch (error) {
            throw new ToolRecoveryError(
              "AGENT_ASSET_SAVED",
              "素材文件已保存，角色配置保存失败；请重新读取角色后合并素材引用",
              {
                directory: localized.directory,
                ...(sheet
                  ? { assets: json(localized.assets) }
                  : { asset: json(localized.assets[0]) }),
                ...(args.as_avatar ? { icon: localized.icon! } : {}),
                reason: error instanceof Error ? error.message : String(error),
              }
            );
          }
        }
      ),
    ],
  };
}
