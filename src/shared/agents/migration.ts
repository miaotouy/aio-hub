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

/**
 * 智能体数据迁移服务
 * 负责处理不同版本间的数据格式兼容和迁移逻辑
 */

import {
  getMessageText,
  normalizeMessageNodeContent,
  textMessageParts,
} from "../chat/content";
import type { ChatAgent, RecallPresetId } from "./types";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  DEFAULT_SUB_AGENT_CONFIG,
  DEFAULT_TOOL_CALL_CONFIG,
} from "./types";
import type { ChatMessageNode } from "../chat/types/message";
import { migrateSkillAgentConfig } from "../skills/agent-access";
import { migrateDistilleryAgentConfig } from "../web-distillery/agent-migration";
import { normalizeAgentKnowledgeAccess } from "./knowledge-access";

export const USER_PROFILE_TEMPLATE = "### {{user}}的档案\n\n{{persona}}";
interface MigrationLogger {
  info(message: string, details: object): void;
}
interface TemplateAnchor {
  hasTemplate?: boolean;
  defaultTemplate?: string;
}
/** Pure migrations shared by the backend owner and import previews. */
export function createAgentMigrator(
  logger: MigrationLogger = { info() {} },
  getAnchorById: (id: string) => TemplateAnchor | undefined = (id) =>
    id === "user_profile"
      ? { hasTemplate: true, defaultTemplate: USER_PROFILE_TEMPLATE }
      : undefined
) {
  const RECALL_AGENT_CONFIG_VERSION = 4;

  interface LegacyRecallBinding {
    kbId: string;
    kbName: string;
    enabled: boolean;
    mode?: "always" | "gate" | "turn" | "static";
    modeParams?: string[];
    limit?: number;
    minScore?: number;
    group?: string;
  }

  interface LegacyRecallConfig {
    enabled: boolean;
    bindings: LegacyRecallBinding[];
    groups?: Array<{
      id: string;
      displayName: string;
      description?: string;
      icon?: string;
      sortOrder?: number;
    }>;
    autoInjectIfMacroMissing?: boolean;
    autoInjectPosition?: "context_head" | "before_last_user";
  }

  interface LegacyRecallSettings {
    defaultEngineId?: string;
    defaultLimit?: number;
    maxRecallChars?: number;
    defaultMinScore?: number;
    resultTemplate?: string;
    emptyText?: string;
    gateScanDepth?: number;
    enableCache?: boolean;
  }

  type LegacyAgentFields = {
    knowledgeBaseConfig?: LegacyRecallConfig;
    knowledgeSettings?: LegacyRecallSettings;
    knowledgeConfig?: Record<string, unknown>;
  };

  /**
   * 执行所有智能体迁移逻辑
   * @param agents 待迁移的智能体列表
   * @returns 是否有数据发生了变更
   */
  function migrateAgents(agents: ChatAgent[]): boolean {
    let hasAnyChanges = false;

    for (const agent of agents) {
      if (migrateAgent(agent)) {
        hasAnyChanges = true;
      }
    }

    return hasAnyChanges;
  }

  /**
   * 迁移环境增强配置
   */
  function migrateExtensionConfig(agent: ChatAgent): boolean {
    if (!agent.extensionConfig) {
      logger.info("迁移环境增强配置 (缺失填充)", { agentId: agent.id });
      agent.extensionConfig = JSON.parse(
        JSON.stringify(DEFAULT_AGENT_EXTENSION_CONFIG)
      );
      return true;
    }
    return false;
  }

  /**
   * 补齐旧版 Agent 文件中缺失的核心详情字段。
   * 这些字段在旧格式中确实可能不存在，属于可安全恢复的默认值。
   */
  function migrateCoreDetails(agent: ChatAgent): boolean {
    let changed = false;

    if (agent.parameters === undefined) {
      agent.parameters = {};
      changed = true;
    }
    if (agent.presetMessages === undefined) {
      agent.presetMessages = [];
      changed = true;
    }
    if (agent.greetings === undefined) {
      agent.greetings = [];
      changed = true;
    }
    if (agent.toolCallConfig === undefined) {
      agent.toolCallConfig = JSON.parse(
        JSON.stringify(DEFAULT_TOOL_CALL_CONFIG)
      );
      changed = true;
    }
    if (
      agent.toolCallConfig &&
      typeof agent.toolCallConfig === "object" &&
      !Array.isArray(agent.toolCallConfig)
    ) {
      for (const [key, value] of Object.entries(DEFAULT_TOOL_CALL_CONFIG)) {
        if (
          (agent.toolCallConfig as unknown as Record<string, unknown>)[key] ===
          undefined
        ) {
          (agent.toolCallConfig as unknown as Record<string, unknown>)[key] =
            structuredClone(value);
          changed = true;
        }
      }
    }
    if (agent.subAgentConfig === undefined) {
      agent.subAgentConfig = JSON.parse(
        JSON.stringify(DEFAULT_SUB_AGENT_CONFIG)
      );
      changed = true;
    }

    if (changed) {
      logger.info("迁移核心详情字段 (缺失填充)", { agentId: agent.id });
    }
    return changed;
  }

  /**
   * 迁移单个智能体的数据
   */
  function migrateAgent(agent: ChatAgent): boolean {
    let hasChanges = false;

    // 0. 先补齐旧文件缺失的核心字段，避免迁移保存被完整性校验拦截。
    if (migrateCoreDetails(agent)) hasChanges = true;
    for (const message of agent.presetMessages ?? []) {
      if (
        !Array.isArray(message.content) ||
        (message.metadata && "reasoningContent" in message.metadata)
      )
        hasChanges = true;
      normalizeMessageNodeContent(message);
    }

    // 1. 迁移旧版 custom 参数格式
    if (migrateCustomParameters(agent)) hasChanges = true;

    // 2. 迁移旧版模板锚点格式
    if (migrateTemplateAnchors(agent)) hasChanges = true;

    // 3. 迁移旧版 InjectionStrategy 格式
    if (migrateInjectionStrategy(agent)) hasChanges = true;

    // 4. 迁移内置资产路径
    if (migratePresetAssetPaths(agent)) hasChanges = true;

    // 5. 迁移环境增强配置
    if (migrateExtensionConfig(agent)) hasChanges = true;

    // 6. 迁移旧版 ST 开场白预设到 greetings
    if (migratePresetGreetings(agent)) hasChanges = true;

    // 7. 迁移 Recall 领域配置与工具权限。
    if (migrateRecallConfiguration(agent)) hasChanges = true;

    // 8. 清理未发布的 Knowledge 阶段性字段，正式授权只使用 knowledgeAccess。
    if (migrateKnowledgeAccess(agent)) hasChanges = true;

    if (migrateDistilleryAgentConfig(agent.toolCallConfig)) hasChanges = true;
    if (migrateSkillAgentConfig(agent.toolCallConfig)) hasChanges = true;

    const canvas = agent.toolCallConfig?.toolSettings?.["web-canvas"];
    const legacyCanvas = canvas?.config;
    if (
      canvas &&
      legacyCanvas &&
      typeof legacyCanvas === "object" &&
      !Array.isArray(legacyCanvas)
    ) {
      for (const key of ["maxRuntimeErrors", "autoIncludeErrors"] as const) {
        const value = legacyCanvas[key];
        if (
          (key === "autoIncludeErrors" && typeof value === "boolean") ||
          (key === "maxRuntimeErrors" &&
            typeof value === "number" &&
            Number.isFinite(value))
        ) {
          if (canvas[key] === undefined) canvas[key] = value;
          delete legacyCanvas[key];
          hasChanges = true;
        }
      }
      if (!Object.keys(legacyCanvas).length) delete canvas.config;
    }
    return hasChanges;
  }

  function migrateRecallConfiguration(agent: ChatAgent): boolean {
    const legacyAgent = agent as ChatAgent & LegacyAgentFields;
    const legacyConfig = legacyAgent.knowledgeBaseConfig;
    const legacySettings = legacyAgent.knowledgeConfig
      ? undefined
      : legacyAgent.knowledgeSettings;
    const toolConfig = agent.toolCallConfig;
    let changed = false;
    const addMigrationIssue = (
      code: "unsupported-legacy-engine" | "unsupported-legacy-profile",
      field: string,
      legacyValue: string
    ) => {
      const issues = (agent.recallMigrationIssues ??= []);
      if (
        issues.some(
          (issue) =>
            issue.code === code &&
            issue.field === field &&
            issue.legacyValue === legacyValue
        )
      ) {
        return;
      }
      issues.push({
        code,
        field,
        legacyValue,
        message: `无法自动迁移旧 Recall ${field}=${legacyValue}；请在 Agent 编辑器中选择算法召回或综合召回。`,
      });
      changed = true;
    };
    const profileToPreset = (profile: unknown, field: string) => {
      if (profile === "semantic" || profile === "associative") {
        return "comprehensive" as RecallPresetId;
      }
      if (typeof profile === "string" && profile) {
        addMigrationIssue("unsupported-legacy-profile", field, profile);
      }
      return undefined;
    };
    const engineToPreset = (engineId: unknown, field: string) => {
      if (engineId === undefined || engineId === null || engineId === "") {
        return "comprehensive" as RecallPresetId;
      }
      if (engineId === "keyword") return "algorithmic" as RecallPresetId;
      if (
        engineId === "vector" ||
        engineId === "lens" ||
        engineId === "blender" ||
        engineId === "semantic" ||
        engineId === "associative"
      ) {
        return "comprehensive" as RecallPresetId;
      }
      if (typeof engineId === "string") {
        addMigrationIssue("unsupported-legacy-engine", field, engineId);
      }
      return undefined;
    };

    const renameRecordKeys = (record: Record<string, unknown> | undefined) => {
      if (!record) return;
      const renameKey = (key: string) =>
        key === "kb-basic"
          ? "recall-basic"
          : key === "kb-admin"
            ? "recall-admin"
            : key.replace(/^kb-(basic|admin)([:_])/, "recall-$1$2");
      for (const [key, value] of Object.entries(record)) {
        const nextKey = renameKey(key);
        if (nextKey === key) continue;
        if (!(nextKey in record)) record[nextKey] = value;
        delete record[key];
        changed = true;
      }
    };

    for (const record of [
      toolConfig?.toolToggles,
      toolConfig?.methodToggles,
      toolConfig?.autoApproveTools,
      toolConfig?.autoApproveMethods,
      toolConfig?.overrides,
    ]) {
      renameRecordKeys(record);
    }

    if (!legacyConfig && !legacySettings) {
      for (const binding of agent.recallConfig?.bindings ?? []) {
        if (!binding.presetId) {
          const presetId = profileToPreset(
            binding.profile,
            `recallConfig.bindings[${binding.recallId}].profile`
          );
          if (presetId) {
            binding.presetId = presetId;
            delete binding.profile;
            changed = true;
          }
        }
      }
      if (agent.recallSettings && !agent.recallSettings.defaultPresetId) {
        const presetId = profileToPreset(
          agent.recallSettings.defaultProfile,
          "recallSettings.defaultProfile"
        );
        if (presetId) {
          agent.recallSettings.defaultPresetId = presetId;
          delete agent.recallSettings.defaultProfile;
          changed = true;
        }
      }
      if (
        (agent.recallConfig || agent.recallSettings) &&
        (agent.version ?? 0) < RECALL_AGENT_CONFIG_VERSION
      ) {
        agent.version = RECALL_AGENT_CONFIG_VERSION;
        changed = true;
      }
      if (changed)
        logger.info("迁移 Agent Recall 工具权限", { agentId: agent.id });
      return changed;
    }

    const defaultPresetId = engineToPreset(
      legacySettings?.defaultEngineId,
      "knowledgeSettings.defaultEngineId"
    );

    if (!agent.recallConfig) {
      agent.recallConfig = {
        enabled: legacyConfig?.enabled ?? false,
        bindings: (legacyConfig?.bindings ?? []).map((binding) => ({
          recallId: binding.kbId,
          recallName: binding.kbName,
          enabled: binding.enabled,
          when: binding.mode,
          whenParams: binding.modeParams,
          limit: binding.limit,
          minScore: binding.minScore,
          group: binding.group,
        })),
        groups: legacyConfig?.groups,
        autoInjectIfMacroMissing: legacyConfig?.autoInjectIfMacroMissing,
        autoInjectPosition: legacyConfig?.autoInjectPosition,
      };
      changed = true;
    }
    if (!agent.recallSettings) {
      agent.recallSettings = {
        ...(defaultPresetId ? { defaultPresetId } : {}),
        defaultLimit: legacySettings?.defaultLimit,
        maxRecallChars: legacySettings?.maxRecallChars,
        defaultMinScore: legacySettings?.defaultMinScore,
        resultTemplate: legacySettings?.resultTemplate,
        emptyText: legacySettings?.emptyText,
        gateScanDepth: legacySettings?.gateScanDepth,
        enableCache: legacySettings?.enableCache,
      };
      changed = true;
    }
    if (agent.recallSettings && !agent.recallSettings.defaultPresetId) {
      const presetId = profileToPreset(
        agent.recallSettings.defaultProfile,
        "recallSettings.defaultProfile"
      );
      if (presetId) {
        agent.recallSettings.defaultPresetId = presetId;
        delete agent.recallSettings.defaultProfile;
        changed = true;
      }
    }
    delete legacyAgent.knowledgeBaseConfig;
    if (legacySettings) delete legacyAgent.knowledgeSettings;
    agent.version = Math.max(agent.version ?? 0, RECALL_AGENT_CONFIG_VERSION);
    logger.info("迁移 Agent Recall 配置", { agentId: agent.id });
    return true;
  }

  function migrateKnowledgeAccess(agent: ChatAgent): boolean {
    const legacyAgent = agent as ChatAgent & LegacyAgentFields;
    const access = normalizeAgentKnowledgeAccess(agent.knowledgeAccess);
    const changed =
      Boolean(legacyAgent.knowledgeConfig || legacyAgent.knowledgeSettings) ||
      JSON.stringify(agent.knowledgeAccess) !== JSON.stringify(access);
    agent.knowledgeAccess = access;
    delete legacyAgent.knowledgeConfig;
    delete legacyAgent.knowledgeSettings;
    if (changed) {
      logger.info("收敛 Agent Knowledge 资料访问权限", { agentId: agent.id });
    }
    return changed;
  }

  /**
   * 迁移旧版 custom 参数格式
   */
  function migrateCustomParameters(agent: ChatAgent): boolean {
    if (agent.parameters?.custom) {
      const custom = agent.parameters.custom as any;
      if (
        typeof custom === "object" &&
        custom !== null &&
        !("enabled" in custom) &&
        !("params" in custom)
      ) {
        logger.info("迁移旧版 custom 参数格式", { agentId: agent.id });
        agent.parameters.custom = {
          enabled: Object.keys(custom).length > 0,
          params: custom,
        };
        return true;
      }
    }
    return false;
  }

  /**
   * 迁移旧版模板锚点格式
   */
  function migrateTemplateAnchors(agent: ChatAgent): boolean {
    if (agent.presetMessages && agent.presetMessages.length > 0) {
      let migratedCount = 0;

      for (const message of agent.presetMessages) {
        if (!message.type) continue;

        const anchor = getAnchorById(message.type);
        if (!anchor?.hasTemplate) continue;

        const legacyFixedTexts = ["用户档案", "user_profile", "User Profile"];
        const isLegacyFixedContent = legacyFixedTexts.some(
          (text) => getMessageText(message).trim() === text
        );

        const needsMigration = !message.content || isLegacyFixedContent;

        if (needsMigration && anchor.defaultTemplate) {
          message.content = textMessageParts(anchor.defaultTemplate);
          migratedCount++;
        }
      }

      if (migratedCount > 0) {
        logger.info("迁移旧版模板锚点格式", {
          agentId: agent.id,
          migratedCount,
        });
        return true;
      }
    }
    return false;
  }

  /**
   * 迁移旧版 InjectionStrategy 格式
   */
  function migrateInjectionStrategy(agent: ChatAgent): boolean {
    if (agent.presetMessages && agent.presetMessages.length > 0) {
      let injectionMigratedCount = 0;

      for (const message of agent.presetMessages) {
        const strategy = message.injectionStrategy;
        if (strategy && !strategy.type) {
          if (strategy.depthConfig) {
            strategy.type = "advanced_depth";
          } else if (strategy.depth !== undefined) {
            strategy.type = "depth";
          } else if (strategy.anchorTarget) {
            strategy.type = "anchor";
          } else {
            strategy.type = "default";
          }
          injectionMigratedCount++;
        }
      }

      if (injectionMigratedCount > 0) {
        logger.info("迁移旧版 InjectionStrategy 格式", {
          agentId: agent.id,
          migratedCount: injectionMigratedCount,
        });
        return true;
      }
    }
    return false;
  }

  /**
   * 迁移内置资产路径 (从 /agent-icons/ 迁移到 /agent-presets/)
   */
  function migratePresetAssetPaths(agent: ChatAgent): boolean {
    let hasChanges = false;

    if (agent.icon && agent.icon.startsWith("/agent-icons/")) {
      const oldIcon = agent.icon;
      const agentIdMatch = oldIcon.match(
        /\/agent-icons\/(.+)\.(jpg|png|webp|gif)$/
      );
      if (agentIdMatch) {
        const presetId = agentIdMatch[1];
        agent.icon = `/agent-presets/${presetId}/icon.jpg`;
        logger.info("迁移内置头像路径", {
          agentId: agent.id,
          oldIcon,
          newIcon: agent.icon,
        });
        hasChanges = true;
      }
    }

    if (agent.assets && agent.assets.length > 0) {
      for (const asset of agent.assets) {
        if (asset.path && asset.path.startsWith("/agent-icons/")) {
          const oldPath = asset.path;
          const agentIdMatch = oldPath.match(/\/agent-icons\/(.+)\.(.+)$/);
          if (agentIdMatch) {
            const presetId = agentIdMatch[1];
            const filename = agentIdMatch[2];
            asset.path = `/agent-presets/${presetId}/${filename}`;
            logger.info("迁移内置资产路径", {
              agentId: agent.id,
              oldPath,
              newPath: asset.path,
            });
            hasChanges = true;
          }
        }
      }
    }

    return hasChanges;
  }

  /**
   * 将早期导入到 presetMessages 的 SillyTavern First Message /
   * Alternate Greeting 迁移到独立 greetings 字段。
   */
  function migratePresetGreetings(agent: ChatAgent): boolean {
    if (agent.greetings && agent.greetings.length > 0) return false;
    if (!agent.presetMessages || agent.presetMessages.length === 0)
      return false;
    const greetingMessages = agent.presetMessages.filter(
      (message: ChatMessageNode) => {
        const name = message.metadata?.stPromptName || message.name || "";
        return name === "First Message" || /^Alternate Greeting\b/.test(name);
      }
    );

    if (greetingMessages.length === 0) return false;

    agent.greetings = greetingMessages.map(
      (message: ChatMessageNode, index: number) => ({
        id: `greeting-${Date.now()}-${index}-${Math.random().toString(36).substring(2, 8)}`,
        name:
          message.metadata?.stPromptName ||
          message.name ||
          (index === 0 ? "First Message" : `Alternate Greeting ${index}`),
        content: getMessageText(message),
        role: message.role === "user" ? "user" : "assistant",
        attachments: message.attachments,
      })
    );

    const greetingIds = new Set(
      greetingMessages.map((message: ChatMessageNode) => message.id)
    );
    agent.presetMessages = agent.presetMessages.filter(
      (message: ChatMessageNode) => !greetingIds.has(message.id)
    );
    agent.displayPresetCount = Math.max(
      0,
      (agent.displayPresetCount || 0) - greetingMessages.length
    );

    logger.info("迁移旧版开局预设到 greetings", {
      agentId: agent.id,
      count: greetingMessages.length,
    });

    return true;
  }

  return { migrateAgent, migrateAgents };
}
export const { migrateAgent, migrateAgents } = createAgentMigrator();
