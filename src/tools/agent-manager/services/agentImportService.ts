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

import {
  assertAgentExchange,
  ORDERED_AGENT_EXPORT,
} from "@/shared/agents/exchange-format";
import { isMessageParts } from "@/shared/chat/content";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import yaml from "js-yaml";
import { readAgentFile } from "./readAgentFile";
import type {
  ExportableAgent,
  AgentExportFile,
  AgentImportPreflightResult,
  ConfirmImportParams,
  BundledWorldbook,
  ParsedAgentImportBundle,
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
  const combinedAgents = bundle.agents;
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

/**
 * 预检导入文件（支持单个或批量）
 * @param files 导入的文件或文件数组
 * @param context 上下文信息（用于冲突检测）
 * @returns 预检结果
 */
export async function preflightImportAgents(
  files: File | File[],
  context: PreflightContext
): Promise<AgentImportPreflightResult> {
  try {
    const fileList = Array.isArray(files) ? files : [files];
    logger.info("开始预检导入文件", { count: fileList.length });

    // 获取全局默认模型配置（暂时设为空，等全局模型设置加入后再补回）
    const defaultModelId = "";

    const combinedAgents: ExportableAgent[] = [];
    const combinedAssets: Record<string, Record<string, ArrayBuffer>> = {};
    const combinedBundledWorldbooks: Record<string, BundledWorldbook[]> = {};
    const combinedWorldbooks: Record<string, STWorldbook> = {};
    const combinedSourceMeta: ParsedAgentImportBundle["sourceMeta"] = {};
    const combinedModelRecommendations: ParsedAgentImportBundle["modelRecommendations"] =
      {};

    const mergeParsedBundle = (bundle: ParsedAgentImportBundle) => {
      for (const agent of bundle.agents) {
        const originalId = agent.id;
        const tempId =
          originalId ||
          `agent-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
        agent.id = tempId;
        combinedAgents.push(agent);
        combinedAssets[tempId] = bundle.assets[originalId || tempId] || {};
        if (bundle.bundledWorldbooks?.[originalId || tempId]) {
          combinedBundledWorldbooks[tempId] =
            bundle.bundledWorldbooks[originalId || tempId];
        }
        if (bundle.embeddedWorldbooks?.[originalId || tempId]) {
          combinedWorldbooks[tempId] =
            bundle.embeddedWorldbooks[originalId || tempId];
        }
        if (bundle.sourceMeta?.[originalId || tempId]) {
          combinedSourceMeta[tempId] = bundle.sourceMeta[originalId || tempId];
        }
        if (bundle.modelRecommendations?.[originalId || tempId]) {
          combinedModelRecommendations[tempId] =
            bundle.modelRecommendations[originalId || tempId];
        }
      }
    };

    // 辅助函数：解析单个文件
    const parseFile = async (file: File) => {
      let agentExportFile: AgentExportFile;
      const fileAssets: Record<string, ArrayBuffer> = {};
      const fileWorldbooks: Record<string, STWorldbook> = {};
      let embeddedBook: STWorldbook | undefined;

      const input = await readAgentFile(file);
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
        mergeParsedBundle(bundle);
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
          modelId: defaultModelId || "",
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

      if ("archive" in input && input.archive) {
        const { zip: zipContent, configPath } = input.archive;
        const agentSubDir = configPath.includes("/")
          ? configPath.substring(0, configPath.lastIndexOf("/") + 1)
          : "";

        // 收集所有资产文件（支持新旧两种结构）
        // 新结构：[agentSubDir]/avatar.png, [agentSubDir]/assets/xxx
        // 旧结构：assets/xxx（根目录）
        const allFiles = Object.keys(zipContent.files);
        for (const filePath of allFiles) {
          const zipEntry = zipContent.files[filePath];
          if (zipEntry.dir) continue;

          // 跳过配置文件和世界书
          if (
            filePath.endsWith(".agent.json") ||
            filePath.endsWith(".agent.yaml") ||
            filePath.endsWith(".agent.yml")
          )
            continue;
          if (filePath.includes("worldbooks/")) continue;

          // 判断是否为资产文件
          let isAsset = false;
          let normalizedPath = filePath;

          if (agentSubDir && filePath.startsWith(agentSubDir)) {
            // 新结构：在智能体子目录下
            const relativePath = filePath.substring(agentSubDir.length);
            if (
              relativePath.startsWith("assets/") ||
              !relativePath.includes("/")
            ) {
              // assets/ 子目录下的文件，或根目录下的文件（如头像）
              isAsset = true;
              normalizedPath = relativePath.startsWith("assets/")
                ? relativePath
                : `assets/${relativePath}`;
            }
          } else if (filePath.startsWith("assets/")) {
            // 旧结构：根目录的 assets/
            isAsset = true;
            normalizedPath = filePath;
          } else if (!agentSubDir && !filePath.includes("/")) {
            // 单 Agent ZIP 的头像位于根目录；在内存中统一为 assets/ 前缀，
            // 以便后续根据 icon 字段将其写回智能体目录根部。
            isAsset = true;
            normalizedPath = `assets/${filePath}`;
          }

          if (isAsset) {
            const binary = await zipEntry.async("arraybuffer");
            fileAssets[normalizedPath] = binary;
          }
        }

        // 处理世界书文件
        const wbFiles = zipContent.file(/worldbooks\/.*/);
        for (const wbFile of wbFiles) {
          if (!wbFile.dir) {
            const text = await wbFile.async("text");
            try {
              if (
                wbFile.name.endsWith(".yaml") ||
                wbFile.name.endsWith(".yml")
              ) {
                fileWorldbooks[wbFile.name] = yaml.load(text) as STWorldbook;
              } else {
                fileWorldbooks[wbFile.name] = JSON.parse(text);
              }
            } catch (e) {
              logger.warn(`解析世界书文件 ${wbFile.name} 失败`, e as Error);
            }
          }
        }
      }

      assertAgentExchange(agentExportFile);
      if (agentExportFile.type === ORDERED_AGENT_EXPORT) {
        for (const agent of agentExportFile.agents) {
          if (
            !agent ||
            typeof agent !== "object" ||
            !Array.isArray(agent.presetMessages) ||
            agent.presetMessages.some(
              (message) => !message || !isMessageParts(message.content)
            )
          ) {
            throw new Error(`文件 ${file.name} 中有无法读取的智能体预设内容`);
          }
        }
      }

      // 将 agent 加入总列表，并分配资产 (按 Agent ID 物理隔离)
      agentExportFile.agents.forEach((agent) => {
        // 使用标准的 agent ID 格式，而不是 randomUUID
        const tempId = `agent-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
        agent.id = tempId;
        combinedSourceMeta[tempId] = {
          source: input.source,
          sourceLabel: input.sourceLabel,
          originalPath: file.name,
        };

        combinedAssets[tempId] = {};
        for (const [path, content] of Object.entries(fileAssets)) {
          combinedAssets[tempId][path] = content;
        }

        // 处理随包导出的世界书
        if (agent.bundledWorldbooks && agent.bundledWorldbooks.length > 0) {
          const resolvedBundled: BundledWorldbook[] = [];
          for (const bundled of agent.bundledWorldbooks) {
            if (bundled.content) {
              resolvedBundled.push(bundled);
            } else if (bundled.fileName && fileWorldbooks[bundled.fileName]) {
              resolvedBundled.push({
                ...bundled,
                content: fileWorldbooks[bundled.fileName],
              });
            }
          }
          if (resolvedBundled.length > 0) {
            combinedBundledWorldbooks[tempId] = resolvedBundled;
          }
        }

        if (!agent.modelId && defaultModelId) {
          agent.modelId = defaultModelId;
        }

        if (embeddedBook) combinedWorldbooks[tempId] = embeddedBook;

        combinedAgents.push(agent);
      });
    };

    await Promise.all(fileList.map((file) => parseFile(file)));

    return await preflightParsedAgentImportBundle(
      {
        agents: combinedAgents,
        assets: combinedAssets,
        bundledWorldbooks: combinedBundledWorldbooks,
        embeddedWorldbooks: combinedWorldbooks,
        sourceMeta: combinedSourceMeta,
        modelRecommendations: combinedModelRecommendations,
      },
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
      ...config
    } = resolved;
    const target = overwriteExisting
      ? store.agents.find((agent) => agent.name === resolved.name)
      : undefined;
    if (target && !target.repositoryRevision)
      throw Error("请重新加载智能体后再导入");
    const embedded = params.embeddedWorldbooks?.[resolved.id ?? ""];
    return {
      mode: target ? "update" : "create",
      config: JSON.parse(JSON.stringify(config)) as Record<string, JsonValue>,
      ...(target
        ? { target: { id: target.id, revision: target.repositoryRevision! } }
        : {}),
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
