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

import {
  getCurrentScope,
  onScopeDispose,
  ref,
  shallowRef,
  toRaw,
  type Ref,
} from "vue";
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
import type {
  ChatMessageNode,
  PresetAttachmentRef,
} from "@/shared/chat/types/message";
import { getMessageText, textMessageParts } from "@/shared/chat/message-parts";
import type {
  AgentAsset,
  ChatAgent,
  PresetMessageGroup,
} from "@/shared/agents/types";
import {
  agentAssetIdentity,
  rewriteAgentAssetReferences,
} from "@/shared/agents/exchange-policy";
import {
  isAgentShortId,
  parseQualifiedAssetNamespace,
  qualifiedAssetNamespace,
  readAgentAssetExchange,
  type AgentAssetIdentity,
} from "@/shared/agents/exchange-format";
import { useAgentAssetContext } from "@/tools/agent-manager/composables/useAgentAssetContext";
import {
  isPromptFile,
  parsePromptFile,
  type ParsedPromptFile,
} from "@/tools/llm-chat/services/sillyTavernParser";
import { cleanupPresetMessageGroupRefs } from "./presetGroupState";
import {
  fixedPresetAsset,
  isPresetAttachmentRef,
  listPresetAssets,
  presetAssetGroupLabel,
  presetAssetOwnerLabel,
  resolveEditorPresetAsset,
  type PresetAssetChoice,
} from "../editors/presetAttachmentAssets";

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
  | "presetAttachments"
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
    presetAttachments: message.presetAttachments,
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

type AttachmentMessage = Pick<
  ChatMessageNode,
  "name" | "presetAttachments" | "type"
>;
type ReviewChoice = { label: string; reference?: PresetAttachmentRef };
type ReviewRow = {
  messageLabel: string;
  assetId: string;
  target: string;
  missing?: boolean;
  choices: ReviewChoice[];
  selected?: number;
};

export type PresetAttachmentReview = {
  mode: "import" | "export";
  rows: ReviewRow[];
  replacePreset: boolean;
};

function formatTarget(choice: PresetAssetChoice) {
  return [
    presetAssetOwnerLabel(choice.owner),
    presetAssetGroupLabel(choice),
    `${choice.asset.id}（${choice.asset.filename}）`,
  ].join(" / ");
}

export function usePresetImportExport(options: {
  localMessages: Ref<ChatMessageNode[]>;
  presetGroups: Ref<PresetMessageGroup[]>;
  presetSources: Ref<PresetSourceAnchor[]>;
  moduleConfig?: Ref<AgentModuleConfig>;
  agentName: Ref<string>;
  onSyncToParent: () => void | Promise<void>;
  importFileInput: Ref<HTMLInputElement | null>;
  agentAssets?: Ref<AgentAsset[] | undefined>;
  agentId?: Ref<string | undefined>;
  agentDisplayName?: Ref<string | undefined>;
  assetGroups?: Ref<ChatAgent["assetGroups"]>;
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
    agentId,
    agentDisplayName,
    assetGroups,
  } = options;
  const { viewer, libraries, identities } = useAgentAssetContext();

  // A standalone preset has no destination role to remap to. Explicit short codes
  // must still refer to their original owner; only self follows the recipient.
  function exportAddressOwners(messages: ChatMessageNode[]) {
    const dependencies = new Map<string, AgentAssetIdentity>();
    const owners = identities.value;
    const prose = messages.map((message) => ({
      ...message,
      metadata: undefined,
      presetAttachments: undefined,
    }));
    rewriteAgentAssetReferences(
      { presetMessages: prose },
      (code) => {
        if (isAgentShortId(code) && !dependencies.has(code)) {
          const owner = owners.find((item) => item.shortId === code);
          if (owner) dependencies.set(code, agentAssetIdentity(owner));
        }
        return code;
      },
      (binding) => binding
    );
    return dependencies.size
      ? { assetDependencies: [...dependencies.values()] }
      : {};
  }

  function importAddressOwners(data: object, messages: ChatMessageNode[]) {
    const { assetDependencies = [] } = readAgentAssetExchange(data);
    rewriteAgentAssetReferences(
      { presetMessages: messages },
      (code, binding) => {
        if (code === "self") return code;
        const matches = assetDependencies.filter(
          (owner) => owner.shortId === code
        );
        const identity =
          binding ??
          parseQualifiedAssetNamespace(code) ??
          (matches.length === 1 ? matches[0] : undefined);
        if (!identity) return isAgentShortId(code) ? `unbound~${code}` : code;
        const local = identities.value.find(
          (item) => item.id === identity.agentId
        );
        return local?.shortId ?? qualifiedAssetNamespace(identity);
      },
      (binding) => binding
    );
  }

  function importMessageAddresses(
    data: Omit<ChatMessageNode, "content"> & { content: string }
  ) {
    const node = { ...data, content: textMessageParts(data.content) };
    importAddressOwners(data, [node]);
    return {
      ...data,
      content: getMessageText(node),
      presetComposition: node.presetComposition,
    };
  }
  const fallback = () => ({
    id: agentId?.value,
    name: agentName.value,
    displayName: agentDisplayName?.value,
    assets: agentAssets?.value,
    assetGroups: assetGroups?.value,
  });

  const attachmentReview = shallowRef<PresetAttachmentReview>();
  let finishReview: ((selections: number[] | undefined) => void) | undefined;
  function closeAttachmentReview(selections?: number[]) {
    const review = attachmentReview.value;
    if (
      selections &&
      review?.rows.some(
        (row, index) => row.choices.length && !row.choices[selections[index]]
      )
    )
      return;
    const finish = finishReview;
    finishReview = undefined;
    attachmentReview.value = undefined;
    finish?.(selections);
  }

  if (getCurrentScope()) onScopeDispose(() => closeAttachmentReview());

  function requestAttachmentReview(
    mode: PresetAttachmentReview["mode"],
    rows: ReviewRow[],
    replacePreset = false
  ) {
    if (!rows.length) return Promise.resolve([]);
    closeAttachmentReview();
    return new Promise<number[] | undefined>((resolve) => {
      finishReview = resolve;
      attachmentReview.value = { mode, rows, replacePreset };
    });
  }

  function resolveReference(reference: PresetAttachmentRef) {
    return resolveEditorPresetAsset(
      reference,
      viewer.value,
      libraries.value,
      fallback()
    );
  }

  function inspectAttachment(
    reference: PresetAttachmentRef,
    messageLabel: string
  ): ReviewRow {
    const resolved = resolveReference(reference);
    const ownerHint = [reference.binding?.name, reference.binding?.shortId]
      .filter(Boolean)
      .join(" · ");
    const modeLabel = reference.binding ? "固定素材" : "跟随当前角色";
    return {
      messageLabel,
      assetId: reference.assetId,
      target: [
        modeLabel,
        resolved ? formatTarget(resolved) : ownerHint,
        resolved ? "" : "素材缺失或无法读取",
      ]
        .filter(Boolean)
        .join(" · "),
      missing: !resolved,
      choices: [],
    };
  }

  function exportAttachmentReferences(references?: PresetAttachmentRef[]) {
    return references?.map((reference) => {
      if (!reference.binding) return reference;
      const resolved = resolveReference(reference);
      if (!resolved) return reference;
      const { owner, asset } = resolved;
      return {
        ...reference,
        assetId: asset.id,
        binding: {
          ...reference.binding,
          shortId: owner.shortId ?? reference.binding.shortId,
          name: owner.displayName || owner.name || reference.binding.name,
        },
      };
    });
  }

  async function reviewExportAttachments(messages: AttachmentMessage[]) {
    const rows = messages.flatMap((message, index) => {
      const anchor = getStructuralAnchor(message.type);
      if (anchor && !anchor.hasTemplate) return [];
      return (message.presetAttachments ?? []).map((reference) =>
        inspectAttachment(reference, message.name || `第 ${index + 1} 条消息`)
      );
    });
    return !!(await requestAttachmentReview("export", rows));
  }

  async function reviewImportedAttachments<T extends AttachmentMessage>(
    messages: T[],
    replacePreset = false
  ): Promise<T[] | undefined> {
    const references = messages.flatMap(({ presetAttachments }) => {
      if (presetAttachments === undefined) return [];
      if (
        !Array.isArray(presetAttachments) ||
        !presetAttachments.every(isPresetAttachmentRef)
      )
        throw new Error("预设附件格式无效");
      return presetAttachments;
    });
    if (!references.length) {
      if (replacePreset) {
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
      return messages;
    }

    const assets = listPresetAssets(viewer.value, libraries.value, fallback());
    const rows = messages.flatMap((message, index) =>
      (message.presetAttachments ?? []).map((reference) => {
        const row = inspectAttachment(
          reference,
          message.name || `第 ${index + 1} 条消息`
        );
        if (reference.binding) return row;
        const matches = assets.filter(
          ({ asset }) => asset.id === reference.assetId
        );
        if (!matches.length) return row;
        const relative = resolveReference(reference);
        const choices: ReviewChoice[] = matches.flatMap((choice) => {
          const fixed = fixedPresetAsset(choice);
          return fixed
            ? [
                {
                  label: `固定素材 · ${formatTarget(choice)}`,
                  reference: { ...reference, ...fixed },
                },
              ]
            : [];
        });
        if (relative)
          choices.unshift({
            label: `跟随当前角色 · ${formatTarget(relative)}`,
            reference,
          });
        choices.push({ label: "移除附件" });
        return {
          ...row,
          target: "请选择此附件要使用的素材",
          missing: false,
          choices,
          selected: matches.length === 1 && relative ? 0 : undefined,
        };
      })
    );
    const selections = await requestAttachmentReview(
      "import",
      rows,
      replacePreset
    );
    if (!selections) return;
    const selected = rows.map((row, index) =>
      row.choices.length
        ? row.choices[selections[index]].reference
        : references[index]
    );
    let index = 0;
    return messages.map((message) => ({
      ...message,
      ...(message.presetAttachments
        ? {
            presetAttachments: message.presetAttachments
              .map(() => selected[index++])
              .filter((reference) => reference !== undefined),
          }
        : {}),
    }));
  }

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
  ) {
    const cleanedMessages = messages
      .filter((m) => !getStructuralAnchor(m.type))
      .map((m) => {
        const cloned = JSON.parse(
          JSON.stringify({
            ...toRaw(compatible ? flattenPresetMessage(m) : m),
            presetAttachments: exportAttachmentReferences(m.presetAttachments),
          })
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
                  template: {
                    ...portableTemplate(
                      compatible ? flattenPresetMessage(message) : message
                    ),
                    presetAttachments: exportAttachmentReferences(
                      message.presetAttachments
                    ),
                  },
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
      ...exportAddressOwners(messages),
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
      .filter((ref) => !resolveReference(ref));
    if (missing.length) {
      customMessage.warning(
        `${success}，有 ${missing.length} 个附件缺失或无法读取，请在消息中重选。`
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
    const importedTemplates = new Set(
      (Array.isArray(data.structuralPositions)
        ? (data.structuralPositions as StructuralPosition[])
        : []
      )
        .filter(
          (position) =>
            position?.template &&
            getStructuralAnchor(position.type)?.hasTemplate
        )
        .map((position) => position.type)
    );
    const importedEntries = messages.filter(
      (message) =>
        !getStructuralAnchor(message.type) ||
        importedTemplates.has(message.type)
    );
    importAddressOwners(data, importedEntries);
    const reviewed = await reviewImportedAttachments(
      importedEntries,
      !!hasDraft
    );
    if (!reviewed) return;
    let reviewedIndex = 0;
    const nextMessages = messages.map((message) =>
      !getStructuralAnchor(message.type) || importedTemplates.has(message.type)
        ? reviewed[reviewedIndex++]
        : message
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
        ...nextMessages
          .map((message) => message.type)
          .filter(isPresetSourceAnchor),
      ]),
    ];
    cleanupPresetMessageGroupRefs(nextMessages, groups);
    localMessages.value = nextMessages;
    await onSyncToParent();
    notifyImportedMessages(reviewed);
  }

  async function handleExport(command: string = "json") {
    const compatible = command.startsWith("current-");
    const format = command.endsWith("yaml") ? "yaml" : "json";
    if (localMessages.value.length === 0)
      return customMessage.warning("没有可导出的预设消息");

    const data = cleanMessagesForExport(localMessages.value, compatible);
    const dataStr =
      format === "yaml" ? yaml.dump(data) : JSON.stringify(data, null, 2);
    if (!(await reviewExportAttachments(localMessages.value))) return;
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
      if (!(await reviewExportAttachments(localMessages.value))) return;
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
    attachmentReview,
    closeAttachmentReview,
    reviewImportedAttachments,
    reviewExportAttachments,
    exportAttachmentReferences,
    exportAddressOwners,
    importMessageAddresses,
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
