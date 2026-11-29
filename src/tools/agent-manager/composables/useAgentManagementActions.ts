// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { reactive, ref } from "vue";
import { ElMessageBox } from "element-plus";
import { requiredPresetFeatures } from "@aiohub/agent-preset-core";
import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";
import yaml from "js-yaml";
import { writeText } from "@/platform/native/clipboard";
import { invoke } from "@/platform/native/core";
import {
  ORDERED_AGENT_EXPORT,
  ORDERED_AGENT_EXPORT_VERSION,
  ORDERED_AGENT_FEATURE,
} from "@/shared/agents/exchange-format";
import type { ChatAgent } from "@/shared/agents/types";
import { stripDefaultContextCompressionPromptsFromParameters } from "@/shared/chat/llm";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useAgentStorage } from "./storage/useAgentStorage";
import { useAgentStore } from "../stores/agentStore";
import type { AgentExportFile } from "../types/agentImportExport";

export type AgentManagementAction =
  | "edit"
  | "duplicate"
  | "upgrade"
  | "refresh"
  | "copy-json"
  | "copy-yaml"
  | "export"
  | "open-directory"
  | "delete";

const errorHandler = createModuleErrorHandler("agent-manager/actions");

export function useAgentManagementActions(options: {
  edit: (agent: ChatAgent) => void | Promise<void>;
  exportAgent: (agent: ChatAgent) => void;
}) {
  const agentStore = useAgentStore();
  const storage = useAgentStorage();
  const refreshingAgentIds = reactive(new Set<string>());
  const upgradeAgent = ref<ChatAgent | null>(null);
  const upgradeDialogVisible = ref(false);

  async function refreshAgent(agent: ChatAgent, name: string) {
    if (refreshingAgentIds.has(agent.id)) return;
    refreshingAgentIds.add(agent.id);
    try {
      const result = await agentStore.refreshAgentFromFile(agent.id);
      if (result.agent) {
        customMessage.success(`智能体 "${name}" 已从配置文件刷新`);
      } else if (result.missing) {
        customMessage.warning(`智能体 "${name}" 的配置文件不存在，未刷新`);
      } else if (result.removed) {
        customMessage.warning(
          `智能体 "${name}" 的配置文件不存在，已从列表移除`
        );
      } else {
        throw new Error(`无法刷新智能体 "${name}"`);
      }
    } finally {
      refreshingAgentIds.delete(agent.id);
    }
  }

  async function copyConfig(
    agentId: string,
    name: string,
    format: "json" | "yaml"
  ) {
    const agent = await storage.loadAgent(agentId);
    if (!agent) throw new Error("找不到智能体，请刷新列表后重试");
    const {
      id,
      repositoryRevision,
      profileId,
      createdAt,
      lastUsedAt,
      ...config
    } = agent;
    const bundle: AgentExportFile = {
      type: ORDERED_AGENT_EXPORT,
      version: ORDERED_AGENT_EXPORT_VERSION,
      requiredFeatures: [
        ...requiredPresetFeatures(config.presetMessages ?? []),
        ORDERED_AGENT_FEATURE,
      ],
      agents: [
        {
          ...config,
          parameters: stripDefaultContextCompressionPromptsFromParameters(
            config.parameters
          ) ?? { maxTokens: DEFAULT_MAX_OUTPUT_TOKENS },
        },
      ],
    };
    await writeText(
      format === "yaml"
        ? yaml.dump(bundle, { noRefs: true })
        : JSON.stringify(bundle, null, 2)
    );
    customMessage.success(
      `智能体 "${name}" 的 ${format.toUpperCase()} 配置已复制到剪贴板`
    );
  }

  async function deleteAgent(agentId: string, name: string) {
    try {
      await ElMessageBox.confirm(
        `确定要删除智能体 "${name}" 吗？智能体将从列表移除，历史配置与资产保留在本地。`,
        "确认删除",
        {
          confirmButtonText: "删除",
          cancelButtonText: "取消",
          type: "warning",
          lockScroll: false,
        }
      );
    } catch {
      return;
    }
    await agentStore.deleteAgent(agentId);
    customMessage.success("智能体已删除");
  }

  const failureMessages: Record<AgentManagementAction, string> = {
    edit: "打开智能体编辑失败",
    duplicate: "创建智能体副本失败",
    upgrade: "打开升级对话框失败",
    refresh: "刷新智能体失败",
    "copy-json": "复制配置失败",
    "copy-yaml": "复制配置失败",
    export: "打开导出对话框失败",
    "open-directory": "打开目录失败",
    delete: "删除智能体失败",
  };

  async function handleAgentAction(
    action: AgentManagementAction,
    agent: ChatAgent
  ) {
    const name = agent.displayName || agent.name;
    try {
      switch (action) {
        case "edit":
          await options.edit(agent);
          break;
        case "duplicate":
          if (await agentStore.duplicateAgent(agent.id)) {
            customMessage.success(`智能体 "${name}" 已复制`);
          }
          break;
        case "upgrade":
          upgradeAgent.value = agent;
          upgradeDialogVisible.value = true;
          break;
        case "refresh":
          await refreshAgent(agent, name);
          break;
        case "copy-json":
        case "copy-yaml":
          await copyConfig(
            agent.id,
            name,
            action === "copy-json" ? "json" : "yaml"
          );
          break;
        case "export":
          options.exportAgent(agent);
          break;
        case "open-directory":
          await invoke("open_file_directory", {
            filePath: await storage.getAgentConfigPath(agent.id),
          });
          break;
        case "delete":
          await deleteAgent(agent.id, name);
          break;
      }
    } catch (error) {
      errorHandler.error(error, failureMessages[action]);
    }
  }

  return {
    handleAgentAction,
    refreshingAgentIds,
    upgradeAgent,
    upgradeDialogVisible,
  };
}
