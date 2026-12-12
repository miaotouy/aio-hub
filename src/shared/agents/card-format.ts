// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isAgentExportType } from "./exchange-format";
import { isCharacterCard, type SillyTavernCharacterCard } from "./tavern-card";
import type { PngMetadataPayload } from "./png-metadata";

function tavernCard<T extends ArrayBuffer | Uint8Array = ArrayBuffer>(
  card: SillyTavernCharacterCard,
  avatar?: T
) {
  const version =
    card.spec === "chara_card_v3"
      ? " V3"
      : card.spec === "chara_card_v2"
        ? " V2"
        : "";
  return {
    source: "silly-tavern" as const,
    sourceLabel: `SillyTavern${version}`,
    card,
    avatar,
  };
}

/** AIO PNGs may include a second, less complete SillyTavern representation. */
export function pngCardFormat<T extends ArrayBuffer | Uint8Array>(
  { aioBundle, stCharacter }: PngMetadataPayload,
  bytes: T
) {
  if (
    aioBundle?.type === "AIO_Agent_Bundle" &&
    aioBundle.compressed &&
    aioBundle.data
  )
    return { source: "aio-archive" as const, data: aioBundle.data as string };
  if (isAgentExportType(aioBundle?.type))
    return {
      source: "aio" as const,
      sourceLabel: "AIO Hub",
      data: aioBundle as unknown,
    };
  return !!stCharacter && isCharacterCard(stCharacter)
    ? tavernCard(stCharacter, bytes)
    : null;
}
export function jsonCardFormat(data: unknown) {
  if (
    data &&
    typeof data === "object" &&
    "type" in data &&
    isAgentExportType(data.type)
  )
    return { source: "aio" as const, sourceLabel: "AIO Hub", data };
  if (data && isCharacterCard(data)) return tavernCard(data);
  return { source: "other-json" as const, data };
}
