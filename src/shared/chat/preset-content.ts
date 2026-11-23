// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  assertPresetComposition,
  compilePresetComposition,
  mapPresetCompositionText,
} from "@aiohub/agent-preset-core";
import {
  getMessageText,
  normalizeMessageNodeContent,
  replaceMessageText,
  textMessageParts,
} from "./content";
import type { ChatMessageNode } from "./types/message";

export function materializePresetMessage<T extends ChatMessageNode>(
  message: T
): T {
  if (!message.presetComposition) return message;
  const result = compilePresetComposition(message.presetComposition);
  return {
    ...message,
    content: textMessageParts(result.content),
    presetContributingParts: result.contributingParts,
  };
}

/** Inspect the selected bodies of enabled presets without changing the editor draft. */
export function someEnabledPresetText(
  messages: readonly ChatMessageNode[],
  groups: readonly { id: string; enabled?: boolean }[],
  matches: (text: string) => boolean
): boolean {
  const disabledGroups = new Set(
    groups.filter((group) => group.enabled === false).map((group) => group.id)
  );
  return messages.some(
    (message) =>
      message.isEnabled !== false &&
      !(message.groupId && disabledGroups.has(message.groupId)) &&
      matches(getMessageText(materializePresetMessage(message)))
  );
}

export function importPresetMessage<T extends ChatMessageNode>(
  message: T,
  map?: (text: string) => string
): T {
  const imported = {
    ...message,
    metadata: message.metadata && { ...message.metadata },
  };
  normalizeMessageNodeContent(imported);
  if (imported.presetComposition !== undefined) {
    assertPresetComposition(imported.presetComposition);
    imported.content = [];
    if (map)
      imported.presetComposition = mapPresetCompositionText(
        imported.presetComposition,
        map
      );
  } else if (map)
    imported.content = replaceMessageText(
      imported.content,
      "text",
      map(getMessageText(imported))
    );
  return imported;
}

export function flattenPresetMessage<T extends ChatMessageNode>(message: T): T {
  const {
    presetComposition: _composition,
    presetContributingParts: _parts,
    ...plain
  } = materializePresetMessage(message);
  return plain as T;
}
