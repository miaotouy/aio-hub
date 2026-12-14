import { importPresetMessage } from "@shared/shared/chat/preset-content";
import { generateUuid } from "@/utils/uuid";
import type { PresetMessage } from "./types/agent";

export function normalizePresetMessages(value: unknown): PresetMessage[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("预设消息列表格式无效");
  return value.map(normalizeImportedMessage);
}

function normalizeImportedMessage(value: unknown): PresetMessage {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("预设消息格式无效");
  const source = value as Record<string, unknown>;
  if (
    source.content === undefined &&
    !source.presetComposition &&
    !source.type &&
    !source.presetAttachments
  )
    throw new Error("预设消息缺少正文");
  const role = ["system", "user", "assistant"].includes(String(source.role))
    ? (source.role as PresetMessage["role"])
    : "system";
  return importPresetMessage({
    ...source,
    id: typeof source.id === "string" && source.id ? source.id : generateUuid(),
    parentId: typeof source.parentId === "string" ? source.parentId : null,
    childrenIds: Array.isArray(source.childrenIds) ? source.childrenIds : [],
    role,
    status:
      source.status === "generating" || source.status === "error"
        ? source.status
        : "complete",
    content: source.content === undefined ? "" : source.content,
    timestamp:
      typeof source.timestamp === "string"
        ? source.timestamp
        : new Date().toISOString(),
  } as PresetMessage);
}
