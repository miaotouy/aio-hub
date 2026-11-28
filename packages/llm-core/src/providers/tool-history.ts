import type { LlmMessage, LlmToolResultContent } from "../types/request";

const adapterOptions = new Map([
  ["openai-compatible", { requiresIds: true, groupResults: false }],
  ["openai-responses", { requiresIds: true, groupResults: false }],
  ["cohere-chat", { requiresIds: true, groupResults: false }],
  ["anthropic-messages", { requiresIds: true, groupResults: true }],
  ["vertex-anthropic", { requiresIds: true, groupResults: true }],
  ["google-generate-content", { requiresIds: false, groupResults: true }],
]);

/** Normalize saved result messages before encoding them for the target protocol. */
export function prepareToolHistory(
  adapterId: string,
  messages: LlmMessage[]
): LlmMessage[] {
  const options = adapterOptions.get(adapterId);
  if (!options) return messages;
  const { requiresIds, groupResults } = options;
  const reserved = new Set<string>();
  if (requiresIds) {
    for (const { content, toolCallId } of messages) {
      if (toolCallId) reserved.add(toolCallId);
      if (typeof content === "string") continue;
      for (const part of content) {
        if (part.type === "tool_use" && part.id) reserved.add(part.id);
        if (part.type === "tool_result" && part.toolUseId)
          reserved.add(part.toolUseId);
      }
    }
  }
  let nextId = 1;
  const callNames = new Map<string, string>();
  const pending: { id: string; name: string }[] = [];
  const result: LlmMessage[] = [];

  for (const message of messages) {
    if (message.role === "assistant") pending.length = 0;
    const { content, toolCallId } = message;
    const parts =
      message.role === "tool" &&
      typeof content === "string" &&
      toolCallId !== undefined
        ? [
            {
              type: "tool_result" as const,
              toolUseId: toolCallId,
              content,
            },
          ]
        : content;
    if (typeof parts === "string") {
      result.push(message);
      continue;
    }
    const normalized = parts.map((part) => {
      if (part.type === "tool_use") {
        if (part.id) {
          callNames.set(part.id, part.name);
          return part;
        }
        if (!requiresIds) return part;
        let id: string;
        do {
          id = `call_aio_${nextId++}`;
        } while (reserved.has(id));
        reserved.add(id);
        pending.push({ id, name: part.name });
        return { ...part, id };
      }
      if (part.type !== "tool_result") return part;
      if (part.toolUseId) {
        const name = part.name ?? callNames.get(part.toolUseId) ?? message.name;
        return name ? { ...part, name } : part;
      }
      if (!requiresIds) return part;
      const index = pending.findIndex(
        ({ name }) => part.name === undefined || name === part.name
      );
      if (index < 0) return part;
      const [call] = pending.splice(index, 1);
      return { ...part, toolUseId: call.id, name: call.name };
    });
    const previous = result[result.length - 1];
    if (
      groupResults &&
      message.role === "tool" &&
      normalized.length &&
      normalized.every(isToolResult) &&
      previous?.role === "tool" &&
      Array.isArray(previous.content) &&
      previous.content.length &&
      previous.content.every(isToolResult)
    ) {
      result[result.length - 1] = {
        ...previous,
        content: [...previous.content, ...normalized],
        sourceKeys: [
          ...(previous.sourceKeys ?? []),
          ...(message.sourceKeys ?? []),
        ],
      };
    } else {
      result.push({ ...message, content: normalized });
    }
  }
  return result;
}

function isToolResult(part: { type: string }): part is LlmToolResultContent {
  return part.type === "tool_result";
}
