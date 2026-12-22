import {
  mergeAgentModuleConfig,
  type AgentModuleConfig,
} from "@/shared/agents/module-contributions";
import {
  requiredPresetFeatures,
  normalizePresetGroupState,
} from "@aiohub/agent-preset-core";
import {
  importPresetMessage,
  flattenPresetMessage,
} from "../../../../shared/chat/preset-content";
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

import { ref, toRaw, type Ref } from "vue";
import { readText, writeText } from "@/platform/native/clipboard";
import { save } from "@/platform/native/dialog";
import { writeTextFile } from "@/platform/native/fs";
import yaml from "js-yaml";
import { ElMessageBox } from "element-plus";
import { customMessage } from "@/utils/customMessage";
import {
  CONTEXT_ANCHORS,
  isPresetSourceAnchor,
  type PresetSourceAnchor,
} from "@/shared/chat/anchors";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { getMessageText, textMessageParts } from "@/shared/chat/message-parts";
import type { PresetMessageGroup } from "../../../../shared/agents/types";
import {
  isPromptFile,
  parsePromptFile,
  type ParsedPromptFile,
} from "@/tools/llm-chat/services/sillyTavernParser";
import { cleanupPresetMessageGroupRefs } from "./presetGroupState";

const getStructuralAnchor = (type?: string) =>
  CONTEXT_ANCHORS.find(
    (anchor) => anchor.id === type && anchor.kind === "placeholder"
  );

type StructuralTemplate = Pick<
  ChatMessageNode,
  | "role"
  | "name"
  | "content"
  | "presetComposition"
  | "groupId"
  | "injectionStrategy"
  | "modelMatch"
  | "roleSwitchMatch"
  | "turnScopedSystem"
  | "toolCondition"
>;

function portableTemplate(message: StructuralTemplate): StructuralTemplate {
  return {
    role: message.role,
    name: message.name,
    content: message.content,
    presetComposition: message.presetComposition,
    groupId: message.groupId,
    injectionStrategy: message.injectionStrategy,
    modelMatch: message.modelMatch,
    roleSwitchMatch: message.roleSwitchMatch,
    turnScopedSystem: message.turnScopedSystem,
    toolCondition: message.toolCondition,
  };
}

interface StructuralPosition {
  type?: ChatMessageNode["type"];
  index: number;
  // Older preset files only provide type and index.
  isEnabled?: boolean;
  template?: StructuralTemplate;
  lastEnabledState?: boolean;
}

export function usePresetImportExport(options: {
  localMessages: Ref<ChatMessageNode[]>;
  presetGroups: Ref<PresetMessageGroup[]>;
  presetSources: Ref<PresetSourceAnchor[]>;
  moduleConfig?: Ref<AgentModuleConfig>;
  agentName: Ref<string>;
  onSyncToParent: () => void | Promise<void>;
  importFileInput: Ref<HTMLInputElement | null>;
  /** 当前 Agent 的资产列表（用于检测悬空引用） */
  agentAssets?: Ref<
    import("../../../../shared/agents/types").AgentAsset[] | undefined
  >;
}) {
  const {
    localMessages,
    presetGroups,
    presetSources,
    moduleConfig,
    agentName,
    onSyncToParent,
    importFileInput,
    agentAssets,
  } = options;

  const showSTImportDialog = ref(false);
  const stImportData = ref<ParsedPromptFile>({
    systemPrompts: [],
    injectionPrompts: [],
    unorderedPrompts: [],
    parameters: {},
  });

  function restoreStructure(
    messages: ChatMessageNode[],
    structuralPositions?: unknown
  ): ChatMessageNode[] {
    const structural = localMessages.value.filter((m) =>
      getStructuralAnchor(m.type)
    );
    const imported = messages.filter((m) => !getStructuralAnchor(m.type));
    if (!Array.isArray(structuralPositions))
      return [...structural, ...imported];

    const positions: StructuralPosition[] = structuralPositions;
    for (const position of positions) {
      const anchor = getStructuralAnchor(position?.type);
      if (!anchor || structural.some((message) => message.type === anchor.id))
        continue;
      structural.push({
        id: `${anchor.id}-placeholder`,
        parentId: null,
        childrenIds: [],
        role: "system",
        type: position.type,
        content: textMessageParts(anchor.defaultTemplate ?? ""),
        status: "complete",
        isEnabled: true,
      });
    }

    const positioned = structural
      .map((anchor) => {
        const position = positions.find((item) => item?.type === anchor.type);
        const index = position?.index;
        let restored = anchor;
        if (typeof position?.isEnabled === "boolean")
          restored = { ...restored, isEnabled: position.isEnabled };
        if (
          position?.template &&
          getStructuralAnchor(anchor.type)?.hasTemplate
        ) {
          const metadata = { ...restored.metadata };
          delete metadata.lastEnabledState;
          if (position.lastEnabledState === true)
            metadata.lastEnabledState = true;
          restored = importPresetMessage({
            ...restored,
            ...portableTemplate(position.template),
            metadata: Object.keys(metadata).length ? metadata : undefined,
          });
        }
        return {
          anchor: restored,
          index:
            typeof index === "number" &&
            Number.isInteger(index) &&
            index >= 0 &&
            index <= imported.length + structural.length - 1
              ? index
              : anchor.type === "chat_history"
                ? Infinity
                : 0,
        };
      })
      .sort((a, b) => a.index - b.index);
    for (const { anchor, index } of positioned)
      imported.splice(index, 0, anchor);
    return imported;
  }

  function cleanMessagesForExport(
    messages: ChatMessageNode[],
    compatible = false
  ): object {
    const cleanedMessages = messages
      .filter((m) => !getStructuralAnchor(m.type))
      .map((m) => {
        const cloned = JSON.parse(
          JSON.stringify(toRaw(compatible ? flattenPresetMessage(m) : m))
        );
        if (cloned.metadata) {
          delete cloned.metadata.lastCalcHash;
          delete cloned.metadata.contentTokens;
          if (Object.keys(cloned.metadata).length === 0) delete cloned.metadata;
        }
        return cloned;
      });
    const structuralPositions: StructuralPosition[] = messages.flatMap(
      (message, index) => {
        const anchor = getStructuralAnchor(message.type);
        if (!anchor) return [];
        return [
          {
            type: message.type,
            index,
            isEnabled: message.isEnabled !== false,
            ...(anchor.hasTemplate
              ? {
                  template: portableTemplate(
                    compatible ? flattenPresetMessage(message) : message
                  ),
                  lastEnabledState: message.metadata?.lastEnabledState,
                }
              : {}),
          },
        ];
      }
    );
    const requiredFeatures = requiredPresetFeatures([
      ...cleanedMessages,
      ...structuralPositions.flatMap(({ template }) =>
        template ? [template] : []
      ),
    ]);
    const hasSources =
      presetSources.value.length > 0 ||
      messages.some((message) => isPresetSourceAnchor(message.type));

    return {
      version: requiredFeatures.length ? 3 : 2,
      ...(requiredFeatures.length ? { requiredFeatures } : {}),
      groups: toRaw(presetGroups.value),
      ...(moduleConfig && Object.keys(moduleConfig.value).length
        ? { moduleConfig: toRaw(moduleConfig.value) }
        : {}),
      ...(hasSources ? { presetSources: toRaw(presetSources.value) } : {}),
      ...(hasSources || structuralPositions.length
        ? { structuralPositions }
        : {}),
      messages: cleanedMessages,
    };
  }

  function notifyImportedMessages(
    messages: ChatMessageNode[],
    success = "导入成功"
  ) {
    const missing = messages
      .flatMap((message) => message.presetAttachments ?? [])
      .filter(
        (ref) => !agentAssets?.value?.some((asset) => asset.id === ref.assetId)
      );
    if (missing.length) {
      customMessage.warning(
        `${success}，当前智能体缺少 ${missing.length} 个附件，请在消息中重新选择附件。`
      );
    } else {
      customMessage.success(success);
    }
  }

  async function importPreset(imported: any) {
    const data = Array.isArray(imported) ? { messages: imported } : imported;
    if (!data || typeof data !== "object" || !("messages" in data))
      throw new Error("数据格式不正确");
    if (
      !Array.isArray(data.messages) ||
      (data.groups !== undefined && !Array.isArray(data.groups))
    )
      throw new Error("预设格式无效");

    const hasDraft =
      presetSources.value.length ||
      presetGroups.value.length ||
      localMessages.value.some((message, index) => {
        const anchor = getStructuralAnchor(message.type);
        if (!anchor || message.isEnabled === false) return true;
        if (!anchor.hasTemplate) return false;
        const {
          content: _content,
          role,
          ...options
        } = portableTemplate(message);
        return (
          index !== 0 ||
          getMessageText(message) !== anchor.defaultTemplate ||
          role !== "system" ||
          Object.values(options).some(Boolean)
        );
      });
    if (hasDraft) {
      try {
        await ElMessageBox.confirm(
          "这将替换当前预设的消息、分组和锚点，确定吗？",
          "覆盖预设",
          {
            type: "warning",
            confirmButtonText: "覆盖",
            cancelButtonText: "取消",
            lockScroll: false,
          }
        );
      } catch {
        return;
      }
    }

    const groups: PresetMessageGroup[] = data.groups ?? [];
    const importedMessages = normalizePresetGroupState<ChatMessageNode>(
      data.messages.map((message: ChatMessageNode) =>
        importPresetMessage(message)
      ),
      groups
    );
    const messages = restoreStructure(
      importedMessages,
      data.structuralPositions
    );
    const sources = Array.isArray(data.presetSources) ? data.presetSources : [];
    if (
      moduleConfig &&
      data.moduleConfig &&
      typeof data.moduleConfig === "object" &&
      !Array.isArray(data.moduleConfig)
    )
      moduleConfig.value = mergeAgentModuleConfig(
        moduleConfig.value,
        data.moduleConfig
      );
    presetGroups.value = groups;
    presetSources.value = [
      ...new Set([
        ...sources.filter(isPresetSourceAnchor),
        ...messages.map((message) => message.type).filter(isPresetSourceAnchor),
      ]),
    ];
    cleanupPresetMessageGroupRefs(messages, groups);
    localMessages.value = messages;
    await onSyncToParent();
    notifyImportedMessages(importedMessages);
  }

  async function handleExport(command: string = "json") {
    const compatible = command.startsWith("current-");
    const format = command.endsWith("yaml") ? "yaml" : "json";
    if (localMessages.value.length === 0)
      return customMessage.warning("没有可导出的预设消息");

    const data = cleanMessagesForExport(localMessages.value, compatible);
    const dataStr =
      format === "yaml" ? yaml.dump(data) : JSON.stringify(data, null, 2);
    const prefix = agentName.value ? `${agentName.value}-` : "";
    const defaultFilename = `${prefix}preset-${new Date().toISOString().split("T")[0]}.${format}`;

    const filePath = await save({
      defaultPath: defaultFilename,
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    });
    if (!filePath) return;

    await writeTextFile(filePath, dataStr);
    customMessage.success(`已成功导出至：${filePath}`);
  }

  async function handleCopy(format: "json" | "yaml" = "json") {
    if (localMessages.value.length === 0)
      return customMessage.warning("没有可复制的消息");
    try {
      const data = cleanMessagesForExport(localMessages.value);
      const dataStr =
        format === "yaml" ? yaml.dump(data) : JSON.stringify(data, null, 2);
      await writeText(dataStr);
      customMessage.success(`预设已作为 ${format.toUpperCase()} 复制`);
    } catch {
      customMessage.error("复制失败");
    }
  }

  async function handlePaste() {
    try {
      const text = await readText();
      if (!text) return customMessage.warning("剪贴板为空");

      let imported: any;
      try {
        imported = JSON.parse(text);
      } catch {
        try {
          imported = yaml.load(text);
        } catch {
          return customMessage.error("剪贴板内容不是有效的 JSON 或 YAML");
        }
      }

      if (
        imported?.role &&
        typeof imported.content === "string" &&
        !imported.messages
      ) {
        return customMessage.warning(
          "剪贴板里是单条消息，请选择「粘贴为新消息」"
        );
      }
      await importPreset(imported);
    } catch (error) {
      customMessage.error(error instanceof Error ? error.message : "粘贴失败");
    }
  }

  function handleImport() {
    importFileInput.value?.click();
  }

  async function handleFileSelected(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      let parsed: any;
      try {
        parsed = JSON.parse(content);
      } catch {
        parsed = yaml.load(content);
      }

      if (isPromptFile(parsed)) {
        stImportData.value = parsePromptFile(parsed);
        showSTImportDialog.value = true;
      } else {
        await importPreset(parsed);
      }
    } catch (error) {
      customMessage.error(error instanceof Error ? error.message : "导入失败");
    } finally {
      (event.target as HTMLInputElement).value = "";
    }
  }

  function handleConfirmSTImport(data: ParsedPromptFile) {
    const newMessages = [
      ...data.systemPrompts,
      ...data.injectionPrompts,
      ...data.unorderedPrompts,
    ];
    if (newMessages.length > 0) {
      const historyIndex = localMessages.value.findIndex(
        (m) => m.type === "chat_history"
      );
      if (historyIndex !== -1) {
        localMessages.value.splice(historyIndex, 0, ...newMessages);
      } else {
        localMessages.value.push(...newMessages);
      }
      onSyncToParent();
      customMessage.success(`成功导入 ${newMessages.length} 条消息`);
    }
    showSTImportDialog.value = false;
  }

  return {
    showSTImportDialog,
    stImportData,
    handleExport,
    handleCopy,
    handlePaste,
    notifyImportedMessages,
    handleImport,
    handleFileSelected,
    handleConfirmSTImport,
  };
}
