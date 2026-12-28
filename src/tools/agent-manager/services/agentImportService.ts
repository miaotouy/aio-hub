// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { assertAgentExchange } from "@/shared/agents/exchange-format";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import yaml from "js-yaml";
import {
  readAgentFile,
  readAgentDirectory,
  readArchiveConfig,
  type AgentArchive,
  type AgentDirectory,
} from "./readAgentFile";
import { agentPackagePaths } from "@/shared/agents/package-paths";
import { agentResourceReferences } from "@/shared/agents/resource-references";
import { clearExchangeMetadata } from "@/shared/agents/exchange-policy";
import type {
  ExportableAgent,
  AgentExportFile,
  AgentImportPreflightResult,
  ConfirmImportParams,
  BundledWorldbook,
  ParsedAgentImportBundle,
  AgentBundleEntry,
} from "../types/agentImportExport";
import { STWorldbook } from "@/shared/worldbook/types";
import { parseCharacterCard } from "@/tools/llm-chat/services/sillyTavernParser";

import { normalizeWorldbook } from "@/tools/st-worldbook-manager/services/worldbookImportService";
import { useWorldbookStore } from "@/tools/st-worldbook-manager/stores/worldbookStore";
import { useAgentStore } from "../stores/agentStore";
import {
  convertVcpChatConfigToImportBundle,
  isVcpChatConfig,
} from "./vcpChatAgentImportService";
import {
  importAgentsInBackground,
  type AgentImportInput,
} from "./agentImportClient";
import type { JsonValue } from "@/shared/runtime/tools";

const logger = createModuleLogger("llm-chat/agentImportService");
const errorHandler = createModuleErrorHandler("llm-chat/agentImportService");

export interface PreflightContext {
  /** 更新已有智能体时保留导入名称；新增导入默认自动避让重名。 */
  mode?: "create" | "update";
  existingAgentNames: string[];
  availableModelIds: string[];
}

async function createPreflightResultFromBundle(
  bundle: ParsedAgentImportBundle,
  context: PreflightContext
): Promise<AgentImportPreflightResult> {
  const combinedAgents = bundle.agents.map((agent) => ({ ...agent }));
  const combinedAssets = bundle.assets || {};
  const combinedBundledWorldbooks = bundle.bundledWorldbooks || {};
  const combinedWorldbooks = bundle.embeddedWorldbooks || {};

  const usedDisplayNames = new Set(context.existingAgentNames);
  if (context.mode !== "update") {
    combinedAgents.forEach((agent) => {
      let targetDisplayName = agent.displayName || agent.name;
      if (usedDisplayNames.has(targetDisplayName)) {
        let counter = 1;
        let newDisplayName = `${targetDisplayName} (${counter})`;
        while (usedDisplayNames.has(newDisplayName)) {
          counter++;
          newDisplayName = `${targetDisplayName} (${counter})`;
        }
        agent.displayName = newDisplayName;
        targetDisplayName = newDisplayName;
      }
      usedDisplayNames.add(targetDisplayName);
    });
  }

  const { availableModelIds } = context;
  const nameConflicts: AgentImportPreflightResult["nameConflicts"] = [];
  const unmatchedModels: AgentImportPreflightResult["unmatchedModels"] = [];
  const worldbookConflicts: NonNullable<
    AgentImportPreflightResult["worldbookConflicts"]
  > = {};

  const worldbookStoreForPreflight = useWorldbookStore();
  const checkWorldbookDuplicate = async (
    content: STWorldbook,
    name: string
  ): Promise<{ isDuplicate: boolean; hasNameConflict: boolean }> => {
    const candidates = worldbookStoreForPreflight.worldbooks.filter(
      (wb) => wb.name === name
    );
    if (candidates.length === 0)
      return { isDuplicate: false, hasNameConflict: false };

    for (const candidate of candidates) {
      const existingContent =
        await worldbookStoreForPreflight.getWorldbookContent(candidate.id);
      if (
        existingContent &&
        JSON.stringify(existingContent.entries) ===
          JSON.stringify(content.entries)
      ) {
        return { isDuplicate: true, hasNameConflict: true };
      }
    }
    return { isDuplicate: false, hasNameConflict: true };
  };

  for (const agent of combinedAgents) {
    const agentId = agent.id!;
    const bundled = combinedBundledWorldbooks[agentId] || [];
    const embedded = combinedWorldbooks[agentId];

    const bundledResults = await Promise.all(
      bundled.map(async (wb) => {
        const result = wb.content
          ? await checkWorldbookDuplicate(wb.content, wb.name)
          : { isDuplicate: false, hasNameConflict: false };
        return { name: wb.name, ...result };
      })
    );

    let embeddedResult:
      { isDuplicate: boolean; hasNameConflict: boolean } | undefined =
      undefined;
    if (embedded) {
      const wbName =
        embedded.metadata?.name ||
        `${agent.displayName || agent.name} 的世界书`;
      embeddedResult = await checkWorldbookDuplicate(
        normalizeWorldbook(embedded),
        wbName
      );
    }

    if (bundledResults.length > 0 || embeddedResult) {
      worldbookConflicts[agentId] = {
        bundled: bundledResults,
        embedded: embeddedResult,
      };
    }
  }

  combinedAgents.forEach((agent, index) => {
    const recommendation = agent.id
      ? bundle.modelRecommendations?.[agent.id]
      : undefined;
    if (
      agent.subAgentConfig?.modelBindingMode === "inherit_caller" &&
      !agent.modelId
    )
      return;
    let isMatched = false;
    if (recommendation?.profileId && recommendation.modelId) {
      isMatched = true;
    } else if (agent.modelId) {
      if (availableModelIds.includes(agent.modelId)) {
        isMatched = true;
      } else if (agent.modelId.includes(":")) {
        const pureModelId = agent.modelId.substring(
          agent.modelId.indexOf(":") + 1
        );
        if (pureModelId && availableModelIds.includes(pureModelId)) {
          isMatched = true;
        }
      }
    }
    if (!isMatched) {
      unmatchedModels.push({
        agentIndex: index,
        agentName: agent.name,
        modelId: agent.modelId,
      });
    }
  });

  return {
    agents: combinedAgents,
    assets: combinedAssets,
    bundledWorldbooks: combinedBundledWorldbooks,
    embeddedWorldbooks: combinedWorldbooks,
    sourceMeta: bundle.sourceMeta,
    modelRecommendations: bundle.modelRecommendations,
    nameConflicts,
    unmatchedModels,
    worldbookConflicts,
  };
}

export async function preflightParsedAgentImportBundle(
  bundle: ParsedAgentImportBundle,
  context: PreflightContext
): Promise<AgentImportPreflightResult> {
  try {
    logger.info("开始预检已解析导入包", { count: bundle.agents.length });
    const result = await createPreflightResultFromBundle(bundle, context);
    logger.info("已解析导入包预检完成", {
      totalAgents: result.agents.length,
      unmatched: result.unmatchedModels.length,
    });
    return result;
  } catch (error) {
    errorHandler.handle(error as Error, { userMessage: "预检导入失败" });
    throw error;
  }
}

/** Temporary keys are scoped to one dialog; a source ID can occur in several files. */
function projectBundle(entries: AgentBundleEntry[]): ParsedAgentImportBundle {
  const bundle: Required<ParsedAgentImportBundle> = {
    agents: [],
    assets: {},
    bundledWorldbooks: {},
    embeddedWorldbooks: {},
    sourceMeta: {},
    modelRecommendations: {},
  };
  for (const entry of entries) {
    const key = crypto.randomUUID();
    bundle.agents.push({ ...entry.definition, id: key });
    bundle.assets[key] = entry.resources;
    if (entry.books?.length) bundle.bundledWorldbooks[key] = entry.books;
    if (entry.embeddedBook) bundle.embeddedWorldbooks[key] = entry.embeddedBook;
    if (entry.source) bundle.sourceMeta[key] = entry.source;
    if (entry.recommendation)
      bundle.modelRecommendations[key] = entry.recommendation;
  }
  return bundle;
}

async function readResources(
  archive: AgentArchive,
  path: string,
  agent: ExportableAgent,
  warnings: string[]
) {
  const layout = agentPackagePaths(
    path,
    archive.configs.length,
    archive.members
  );
  const files: Record<string, ArrayBuffer> = Object.create(null);
  for (const ref of agentResourceReferences(agent)) {
    const relative = ref.value.replace(/\\/g, "/");
    if (
      /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(relative) ||
      (ref.avatar && !/[/.]/.test(relative))
    )
      continue;
    const member = layout.resource(relative);
    if (!member) {
      if (!ref.slot.startsWith("avatarHistory."))
        warnings.push(`缺少资源：${relative}`);
      continue;
    }
    // Keep avatar.png and assets/avatar.png distinct, even if their basenames match.
    const key = member.startsWith(layout.privateBase)
      ? member.slice(layout.privateBase.length)
      : member;
    if (!files[key]) files[key] = await archive.members.get(member)!();
  }
  return files;
}

async function readBooks(
  archive: AgentArchive | undefined,
  path: string,
  books: BundledWorldbook[],
  cache: Map<string, STWorldbook>,
  warnings: string[]
) {
  const result: BundledWorldbook[] = [];
  const layout =
    archive && agentPackagePaths(path, archive.configs.length, archive.members);
  for (const book of books) {
    if (book.content) {
      result.push(book);
      continue;
    }
    const member = book.fileName && layout?.book(book.fileName);
    if (!member || !archive) {
      warnings.push(`缺少世界书：${book.name}`);
      continue;
    }
    let content = cache.get(member);
    if (!content) {
      const text = new TextDecoder().decode(
        await archive.members.get(member)!()
      );
      content = (
        /\.ya?ml$/i.test(member) ? yaml.load(text) : JSON.parse(text)
      ) as STWorldbook;
      if (!content || !content.entries)
        throw Error(`无法读取世界书：${member}`);
      cache.set(member, content);
    }
    result.push({ ...book, content });
  }
  return result;
}

/**
 * 预检导入文件（支持单个或批量）
 * @param files 导入的文件或文件数组
 * @param context 上下文信息（用于冲突检测）
 * @returns 预检结果
 */
export async function preflightImportAgents(
  files: File | File[] | AgentDirectory,
  context: PreflightContext
): Promise<AgentImportPreflightResult> {
  try {
    const fileList = Array.isArray(files) ? files : [files];
    if (!fileList.length) throw Error("请选择智能体配置");
    logger.info("开始预检导入文件", { count: fileList.length });

    const entries: AgentBundleEntry[] = [];
    // 辅助函数：解析单个文件
    const parseFile = async (file: File | AgentDirectory) => {
      let agentExportFile: AgentExportFile;
      const fileAssets: Record<string, ArrayBuffer> = {};

      let embeddedBook: STWorldbook | undefined;

      const input =
        "members" in file
          ? await readAgentDirectory(file)
          : await readAgentFile(file);
      if (!input)
        throw new Error(`无法从 ${file.name} 读取智能体配置或酒馆角色卡`);
      if (input.source === "other-json") {
        const jsonData = input.data;
        if (!isVcpChatConfig(jsonData))
          throw new Error(`文件 ${file.name} 中没有可导入的智能体配置`);
        const bundle = await convertVcpChatConfigToImportBundle(jsonData, {
          originalId: jsonData.name || file.name,
          originalPath: file.name,
          warnings: [
            "裸 config.json 导入无法自动读取同级头像和 regex_rules.json。",
          ],
        });
        for (const definition of bundle.agents) {
          const key = definition.id!;
          entries.push({
            definition,
            resources: bundle.assets[key] ?? {},
            books: bundle.bundledWorldbooks?.[key],
            embeddedBook: bundle.embeddedWorldbooks?.[key],
            source: bundle.sourceMeta?.[key],
            recommendation: bundle.modelRecommendations?.[key],
          });
        }
        return;
      }
      if (input.source === "silly-tavern") {
        const jsonData = input.card;
        const { agent: parsedAgent, presetMessages } =
          parseCharacterCard(jsonData);

        if (!parsedAgent.name) {
          throw new Error(`角色卡文件 ${file.name} 缺少 'name' 字段。`);
        }

        // PNG 直接使用卡片原图，JSON 解析内嵌头像。
        let finalIcon = parsedAgent.icon;
        if (input.avatar) {
          finalIcon = `assets/avatar-${Date.now()}.png`;
          fileAssets[finalIcon] = input.avatar;
        } else if (finalIcon && finalIcon.startsWith("data:image")) {
          try {
            const base64Data = finalIcon.split(",")[1];
            const buffer = Uint8Array.from(atob(base64Data), (c) =>
              c.charCodeAt(0)
            ).buffer;
            const assetPath = `assets/avatar-${Date.now()}.png`;
            fileAssets[assetPath] = buffer;
            finalIcon = assetPath; // 更新 icon 路径为临时资产路径
          } catch (e) {
            logger.warn("解析 Base64 头像失败，将忽略该头像", { error: e });
            finalIcon = undefined;
          }
        }

        const exportableAgent: ExportableAgent & { avatarHistory: string[] } = {
          ...parsedAgent,
          name: parsedAgent.name,
          icon: finalIcon,
          avatarHistory: finalIcon ? [finalIcon] : [],
          modelId: "",
          parameters: parsedAgent.parameters || {},
          presetMessages,
        };

        agentExportFile = {
          version: 1,
          type: "AIO_Agent_Export",
          agents: [exportableAgent],
        };

        // 提取嵌入的世界书
        const characterBook =
          jsonData.character_book || jsonData.data?.character_book;
        if (characterBook && characterBook.entries) {
          embeddedBook = characterBook;
        }
      } else {
        agentExportFile = input.data;
      }

      const archive =
        "archive" in input ? (input.archive as AgentArchive) : undefined;
      const paths = archive?.configs ?? [file.name];
      const bookCache = new Map<string, STWorldbook>();
      for (const [index, path] of paths.entries()) {
        const config =
          index === 0
            ? agentExportFile
            : await readArchiveConfig(archive!, path);
        assertAgentExchange(config, path);
        for (const sourceAgent of config.agents) {
          if (
            !sourceAgent ||
            typeof sourceAgent.name !== "string" ||
            !sourceAgent.name.trim()
          )
            throw Error(`${path} 中缺少智能体名称`);
          const agent = structuredClone(sourceAgent);
          const warnings: string[] = [];
          const assets = archive
            ? await readResources(archive, path, agent, warnings)
            : fileAssets;
          const books = await readBooks(
            archive,
            path,
            agent.bundledWorldbooks ?? [],
            bookCache,
            warnings
          );
          clearExchangeMetadata(agent);
          entries.push({
            definition: agent,
            resources: assets,
            books,
            embeddedBook,
            source: {
              source: input.source,
              sourceLabel: input.sourceLabel,
              originalPath:
                archive && paths.length > 1
                  ? `${file.name} / ${path}`
                  : file.name,
              ...(warnings.length ? { warnings } : {}),
            },
          });
        }
      }
    };
    // Source order determines collision suffixes and the upgrade selection list.
    for (const file of fileList) await parseFile(file);

    return await preflightParsedAgentImportBundle(
      projectBundle(entries),
      context
    );
  } catch (error) {
    errorHandler.handle(error as Error, { userMessage: "预检导入失败" });
    throw error;
  }
}

/**
 * 提交导入请求，处理资产并持久化 Agent
 */
export async function commitImportAgents(
  params: ConfirmImportParams
): Promise<void> {
  const store = useAgentStore(),
    worldbooks = useWorldbookStore();
  const inputs: AgentImportInput[] = params.resolvedAgents.map((resolved) => {
    const {
      finalProfileId,
      finalModelId,
      overwriteExisting,
      newName,
      target: selectedTarget,
      ...config
    } = resolved;
    clearExchangeMetadata(config);
    const target = overwriteExisting ? selectedTarget : undefined;
    if (overwriteExisting && !target?.revision)
      throw Error("请重新加载并选择要更新的智能体");
    const embedded = params.embeddedWorldbooks?.[resolved.id ?? ""];
    return {
      mode: target ? "update" : "create",
      config: JSON.parse(JSON.stringify(config)) as Record<string, JsonValue>,
      ...(target ? { target } : {}),
      name: newName ?? resolved.name,
      profileId: finalProfileId,
      modelId: finalModelId,
      assets: params.assets[resolved.id ?? ""] ?? {},
      worldbooks: [
        ...(embedded
          ? [{ content: embedded as unknown as JsonValue, normalize: true }]
          : []),
        ...(params.bundledWorldbooks?.[resolved.id ?? ""] ?? [])
          .filter((book) => book.content)
          .map((book) => ({
            name: book.name,
            content: book.content as unknown as JsonValue,
            normalize: false,
          })),
      ],
    };
  });
  try {
    await importAgentsInBackground(inputs);
  } finally {
    await Promise.allSettled([store.loadAgents(), worldbooks.loadWorldbooks()]);
  }
}
