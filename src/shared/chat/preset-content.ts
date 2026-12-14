// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  type PresetComposition,
  type PresetContribution,
  assertPresetComposition,
  compilePresetComposition,
  mapPresetCompositionText,
} from "@aiohub/agent-preset-core";
import {
  type MessagePart,
  getMessageText,
  normalizeMessageNodeContent,
  replaceMessageText,
  textMessageParts,
} from "./message-parts";

interface OrderedPreset {
  content: MessagePart[];
  metadata?: object;
  presetComposition?: PresetComposition;
  presetContributingParts?: PresetContribution[];
  isEnabled?: boolean;
  groupId?: string;
}

export function materializePresetMessage<T extends OrderedPreset>(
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

/** The prompt, preview and token counter use the same text projection. */
export function presetMessageText(message: OrderedPreset): string {
  return getMessageText(materializePresetMessage(message));
}

/** Inspect the selected bodies of enabled presets without changing the editor draft. */
export function someEnabledPresetText(
  messages: readonly OrderedPreset[],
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
      matches(presetMessageText(message))
  );
}

export function importPresetMessage<T extends OrderedPreset>(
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

export function flattenPresetMessage<T extends OrderedPreset>(message: T): T {
  const {
    presetComposition: _composition,
    presetContributingParts: _parts,
    ...plain
  } = materializePresetMessage(message);
  return plain as T;
}
