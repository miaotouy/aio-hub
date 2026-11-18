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
  isAgentExportType,
  ORDERED_AGENT_EXPORT,
} from "@/shared/agents/exchange-format";
import { isMessageParts } from "@/shared/chat/content";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import JSZip from "jszip";
import yaml from "js-yaml";
import type {
  ExportableAgent,
  AgentExportFile,
  AgentImportPreflightResult,
  ConfirmImportParams,
  BundledWorldbook,
  ParsedAgentImportBundle,
} from "../types/agentImportExport";
import { STWorldbook } from "@/shared/worldbook/types";
import {
  isCharacterCard,
  parseCharacterCard,
  type SillyTavernCharacterCard,
} from "@/tools/llm-chat/services/sillyTavernParser";
import { parsePngMetadata } from "@/utils/pngMetadataReader";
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

      if (file.name.endsWith(".zip")) {
        const zip = new JSZip();
        const zipContent = await zip.loadAsync(file);

        const agentJsonFile = zipContent.file(/\.agent\.json$/)[0];
        const agentYamlFile = zipContent.file(/\.agent\.(yaml|yml)$/)[0];

        if (agentJsonFile) {
          const agentJsonText = await agentJsonFile.async("text");
          agentExportFile = JSON.parse(agentJsonText);
        } else if (agentYamlFile) {
          const agentYamlText = await agentYamlFile.async("text");
          agentExportFile = yaml.load(agentYamlText) as AgentExportFile;
        } else {
          throw new Error(
            `ZIP 文件 ${file.name} 中未找到 agent.json 或 agent.yaml`
          );
        }

        // 获取配置文件所在的目录（可能在根目录或子文件夹中）
        const configFile = agentJsonFile || agentYamlFile;
        const configPath = configFile.name;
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
      } else if (file.name.endsWith(".json")) {
        const jsonText = await file.text();
        const jsonData = JSON.parse(jsonText);

        if (isCharacterCard(jsonData)) {
          // 这是酒馆角色卡
          const { agent: parsedAgent, presetMessages } =
            parseCharacterCard(jsonData);

          if (!parsedAgent.name) {
            throw new Error(`角色卡文件 ${file.name} 缺少 'name' 字段。`);
          }

          // 处理 Base64 头像
          let finalIcon = parsedAgent.icon;
          if (finalIcon && finalIcon.startsWith("data:image")) {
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

          const exportableAgent: ExportableAgent = {
            ...parsedAgent,
            name: parsedAgent.name,
            icon: finalIcon,
            modelId: defaultModelId || "",
            parameters: parsedAgent.parameters || {},
            presetMessages,
          };

          // 初始化 avatarHistory（通过 as any 绕过类型检查）
          (exportableAgent as any).avatarHistory = finalIcon ? [finalIcon] : [];

          agentExportFile = {
            version: 1,
            type: "AIO_Agent_Export",
            agents: [exportableAgent],
          };

          // 提取嵌入的世界书
          const characterBook =
            jsonData.character_book || jsonData.data?.character_book;
          if (characterBook && characterBook.entries) {
            (exportableAgent as any)._tempWorldbook = characterBook;
          }
        } else if (isVcpChatConfig(jsonData)) {
          const bundle = await convertVcpChatConfigToImportBundle(jsonData, {
            originalId: jsonData.name || file.name,
            originalPath: file.name,
            warnings: [
              "裸 config.json 导入无法自动读取同级头像和 regex_rules.json。",
            ],
          });
          mergeParsedBundle(bundle);
          return;
        } else {
          agentExportFile = jsonData;
        }
      } else if (file.name.endsWith(".yaml") || file.name.endsWith(".yml")) {
        const yamlText = await file.text();
        agentExportFile = yaml.load(yamlText) as AgentExportFile;
      } else if (file.name.endsWith(".png")) {
        const buffer = await file.arrayBuffer();
        const { aioBundle, stCharacter } = await parsePngMetadata(buffer);

        if (
          aioBundle &&
          aioBundle.type === "AIO_Agent_Bundle" &&
          aioBundle.compressed &&
          aioBundle.data
        ) {
          const jsonData = aioBundle;
          const zipBase64 = jsonData.data;
          const zipBinaryString = atob(zipBase64);
          const zipBytes = new Uint8Array(zipBinaryString.length);
          for (let i = 0; i < zipBinaryString.length; i++) {
            zipBytes[i] = zipBinaryString.charCodeAt(i);
          }

          const zip = new JSZip();
          const zipContent = await zip.loadAsync(zipBytes);

          const agentJsonFile = zipContent.file(/\.agent\.json$/)[0];
          const agentYamlFile = zipContent.file(/\.agent\.(yaml|yml)$/)[0];

          if (agentJsonFile) {
            const agentJsonText = await agentJsonFile.async("text");
            agentExportFile = JSON.parse(agentJsonText);
          } else if (agentYamlFile) {
            const agentYamlText = await agentYamlFile.async("text");
            agentExportFile = yaml.load(agentYamlText) as AgentExportFile;
          } else {
            throw new Error(
              `PNG 包中的 ZIP 数据未包含 agent.json 或 agent.yaml`
            );
          }

          // 获取配置文件所在的目录
          const configFile = agentJsonFile || agentYamlFile;
          const configPath = configFile.name;
          const agentSubDir = configPath.includes("/")
            ? configPath.substring(0, configPath.lastIndexOf("/") + 1)
            : "";

          // 收集所有资产文件（支持新旧两种结构）
          const allFiles = Object.keys(zipContent.files);
          for (const filePath of allFiles) {
            const zipEntry = zipContent.files[filePath];
            if (zipEntry.dir) continue;

            if (
              filePath.endsWith(".agent.json") ||
              filePath.endsWith(".agent.yaml") ||
              filePath.endsWith(".agent.yml")
            )
              continue;
            if (filePath.includes("worldbooks/")) continue;

            let isAsset = false;
            let normalizedPath = filePath;

            if (agentSubDir && filePath.startsWith(agentSubDir)) {
              const relativePath = filePath.substring(agentSubDir.length);
              if (
                relativePath.startsWith("assets/") ||
                !relativePath.includes("/")
              ) {
                isAsset = true;
                normalizedPath = relativePath.startsWith("assets/")
                  ? relativePath
                  : `assets/${relativePath}`;
              }
            } else if (filePath.startsWith("assets/")) {
              isAsset = true;
              normalizedPath = filePath;
            } else if (!agentSubDir && !filePath.includes("/")) {
              // 单 Agent PNG 包内的 ZIP 同样允许头像位于根目录。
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
        } else if (aioBundle && isAgentExportType(aioBundle.type)) {
          agentExportFile = aioBundle;
        } else if (stCharacter && isCharacterCard(stCharacter)) {
          const jsonData = stCharacter;
          const { agent: parsedAgent, presetMessages } = parseCharacterCard(
            jsonData as SillyTavernCharacterCard
          );

          if (!parsedAgent.name) {
            throw new Error(`角色卡文件 ${file.name} 缺少 'name' 字段。`);
          }
          const assetPath = `assets/avatar-${Date.now()}.png`;
          fileAssets[assetPath] = buffer;

          const exportableAgent: ExportableAgent = {
            ...parsedAgent,
            name: parsedAgent.name,
            icon: assetPath,
            modelId: defaultModelId || "",
            parameters: parsedAgent.parameters || {},
            presetMessages,
          };

          // 初始化 avatarHistory（通过 as any 绕过类型检查）
          (exportableAgent as any).avatarHistory = [assetPath];

          agentExportFile = {
            version: 1,
            type: "AIO_Agent_Export",
            agents: [exportableAgent],
          };

          // 提取嵌入的世界书
          const characterBook =
            jsonData.character_book || jsonData.data?.character_book;
          if (characterBook && characterBook.entries) {
            (exportableAgent as any)._tempWorldbook = characterBook;
          }
        } else {
          throw new Error(
            `无法从 PNG 文件 ${file.name} 中解析出支持的格式 (AIO Bundle 或 SillyTavern)。`
          );
        }
      } else {
        throw new Error(`不支持的文件格式: ${file.name}`);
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

        // 处理暂存的世界书 (酒馆角色卡内嵌)
        if ((agent as any)._tempWorldbook) {
          combinedWorldbooks[tempId] = (agent as any)._tempWorldbook;
          delete (agent as any)._tempWorldbook;
        }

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
