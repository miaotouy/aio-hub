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
import type { PresetMessageGroup } from "../../../../shared/agents/types";
import {
  isPromptFile,
  parsePromptFile,
  type ParsedPromptFile,
} from "@/tools/llm-chat/services/sillyTavernParser";
import { cleanupPresetMessageGroupRefs } from "./presetGroupState";

export function usePresetImportExport(options: {
  localMessages: Ref<ChatMessageNode[]>;
  presetGroups: Ref<PresetMessageGroup[]>;
  presetSources: Ref<PresetSourceAnchor[]>;
  moduleConfig?: Ref<AgentModuleConfig>;
  agentName: Ref<string>;
  onSyncToParent: () => void;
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

  const isStructuralAnchor = (type?: string) =>
    CONTEXT_ANCHORS.some(
      (anchor) => anchor.id === type && anchor.kind === "placeholder"
    );

  function replaceMessages(
    messages: ChatMessageNode[],
    sources?: unknown,
    structuralPositions?: unknown
  ) {
    const structural = localMessages.value.filter((m) =>
      isStructuralAnchor(m.type)
    );
    const imported = messages.filter((m) => !isStructuralAnchor(m.type));
    presetSources.value = [
      ...new Set([
        ...(Array.isArray(sources) ? sources.filter(isPresetSourceAnchor) : []),
        ...imported.map((message) => message.type).filter(isPresetSourceAnchor),
      ]),
    ];
    if (!Array.isArray(structuralPositions)) {
      localMessages.value = [...structural, ...imported];
      return;
    }
    const positioned = structural
      .map((anchor) => {
        const index = structuralPositions.find(
          (item) => item?.type === anchor.type
        )?.index;
        return {
          anchor,
          index:
            Number.isInteger(index) &&
            index >= 0 &&
            index <= imported.length + structural.length - 1
              ? Number(index)
              : anchor.type === "chat_history"
                ? Infinity
                : 0,
        };
      })
      .sort((a, b) => a.index - b.index);
    for (const { anchor, index } of positioned)
      imported.splice(index, 0, anchor);
    localMessages.value = imported;
  }

  function cleanMessagesForExport(
    messages: ChatMessageNode[],
    compatible = false
  ): object {
    const cleanedMessages = messages
      .filter((m) => !isStructuralAnchor(m.type))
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

    return {
      version: cleanedMessages.some((message) => message.presetComposition)
        ? 3
        : 2,
      ...(cleanedMessages.some((message) => message.presetComposition)
        ? {
            requiredFeatures: requiredPresetFeatures(
              compatible ? [] : localMessages.value
            ),
          }
        : {}),
      groups: toRaw(presetGroups.value),
      ...(moduleConfig && Object.keys(moduleConfig.value).length
        ? { moduleConfig: toRaw(moduleConfig.value) }
        : {}),
      ...(presetSources.value.length ||
      messages.some((message) => isPresetSourceAnchor(message.type))
        ? {
            presetSources: toRaw(presetSources.value),
            structuralPositions: messages.flatMap((message, index) =>
              isStructuralAnchor(message.type)
                ? [{ type: message.type, index }]
                : []
            ),
          }
        : {}),
      messages: cleanedMessages,
    };
  }

  /**
   * 检测导入消息中的悬空预设附件引用
   * 返回悬空引用的数量
   */
  function detectDanglingAttachmentRefs(messages: ChatMessageNode[]): {
    total: number;
    dangling: number;
    details: string[];
  } {
    const assets = agentAssets?.value;
    let total = 0;
    let dangling = 0;
    const details: string[] = [];

    for (const msg of messages) {
      if (!msg.presetAttachments || msg.presetAttachments.length === 0)
        continue;
      for (const ref of msg.presetAttachments) {
        total++;
        if (!assets || !assets.find((a) => a.id === ref.assetId)) {
          dangling++;
          details.push(
            `消息 "${msg.name || msg.role}" 引用了不存在的资产 "${ref.assetId}"`
          );
        }
      }
    }

    return { total, dangling, details };
  }

  function applyImportedData(importedData: any) {
    if (
      importedData &&
      typeof importedData === "object" &&
      !Array.isArray(importedData) &&
      "messages" in importedData
    ) {
      // v2+ 格式：含 messages 字段的对象
      if (
        !Array.isArray(importedData.messages) ||
        (importedData.groups !== undefined &&
          !Array.isArray(importedData.groups))
      )
        throw new Error("预设格式无效");
      const processed = normalizePresetGroupState<ChatMessageNode>(
        importedData.messages.map((message: ChatMessageNode) =>
          importPresetMessage(message)
        ),
        importedData.groups || []
      );
      if (
        moduleConfig &&
        importedData.moduleConfig &&
        typeof importedData.moduleConfig === "object" &&
        !Array.isArray(importedData.moduleConfig)
      )
        moduleConfig.value = mergeAgentModuleConfig(
          moduleConfig.value,
          importedData.moduleConfig
        );
      presetGroups.value = importedData.groups || [];
      replaceMessages(
        processed,
        importedData.presetSources,
        importedData.structuralPositions
      );
      cleanupPresetMessageGroupRefs(localMessages.value, presetGroups.value);
      onSyncToParent();

      // 检测悬空附件引用
      const refCheck = detectDanglingAttachmentRefs(processed);
      if (refCheck.dangling > 0) {
        customMessage.warning(
          `导入成功，但有 ${refCheck.dangling} 个附件引用指向不存在的资产（共 ${refCheck.total} 个引用）。这些附件在发送时将被跳过。`
        );
      } else {
        customMessage.success("导入成功");
      }
    } else if (Array.isArray(importedData)) {
      // v1 格式（纯数组）
      const processed = importedData.map((message: ChatMessageNode) =>
        importPresetMessage(message)
      );
      replaceMessages(processed);
      presetGroups.value = [];
      cleanupPresetMessageGroupRefs(localMessages.value, presetGroups.value);
      onSyncToParent();

      // 检测悬空附件引用
      const refCheck = detectDanglingAttachmentRefs(processed);
      if (refCheck.dangling > 0) {
        customMessage.warning(
          `导入成功，但有 ${refCheck.dangling} 个附件引用指向不存在的资产（共 ${refCheck.total} 个引用）。这些附件在发送时将被跳过。`
        );
      } else {
        customMessage.success("导入成功");
      }
    } else {
      customMessage.error("数据格式不正确");
    }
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

      const hasRealMessages =
        presetSources.value.length ||
        localMessages.value.some((m) => !isStructuralAnchor(m.type));
      if (hasRealMessages) {
        await ElMessageBox.confirm(
          "这将覆盖当前预设消息和来源锚点，确定吗？",
          "确认粘贴",
          {
            type: "warning",
            confirmButtonText: "覆盖",
            cancelButtonText: "取消",
            lockScroll: false,
          }
        ).catch(() => {
          throw new Error("User cancelled");
        });
      }

      applyImportedData(imported);
    } catch (error: any) {
      if (error.message !== "User cancelled")
        customMessage.error(error.message || "粘贴失败");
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
        applyImportedData(parsed);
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
    handleImport,
    handleFileSelected,
    handleConfirmSTImport,
  };
}
