// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { DailyNoteDisplay } from "@/shared/rich-text/types";
import { parseNativeArguments } from "../../../shared/chat/native-tool-history";
import type { NativeToolCallFields } from "@/shared/chat/types/message";

export function resolveNativeDailyNoteDisplay(call: NativeToolCallFields) {
  if (call.toolId !== "vcp:DailyNote" ||
      (call.methodName !== "create" && call.methodName !== "update")) return null;
  const args = parseNativeArguments(call.nativeArguments);
  if (!args || Object.values(args).some((value) => typeof value !== "string"))
    return null;
  const fields = new Set(Object.keys(args).map((key) => key.toLowerCase()));
  if (call.methodName === "create" ? !fields.has("content") : !fields.has("target") || !fields.has("replace"))
    return null;
  return resolveDailyNoteDisplay({
    tool_name: "DailyNote",
    command: call.methodName,
    args: args as Record<string, string>,
  });
}

/** Resolve display fields after the existing protocol/JSON parser has read them. */
export function resolveDailyNoteDisplay(request: {
  tool_name: string;
  command: string;
  maid?: string;
  args: Record<string, string>;
  isResult?: boolean;
}): DailyNoteDisplay | null {
  if (
    request.isResult ||
    (request.tool_name.trim().toLowerCase() !== "dailynote" &&
      request.tool_name.trim() !== "vcp:DailyNote")
  )
    return null;
  const fields = Object.fromEntries(
    Object.entries(request.args).map(([key, value]) => [
      key.toLowerCase(),
      value,
    ])
  );
  const command = request.command.trim().toLowerCase();
  const update =
    command === "update" ||
    (!command && fields.target !== undefined && fields.replace !== undefined);
  if (
    !update &&
    command !== "create" &&
    (command || fields.content === undefined)
  )
    return null;
  return {
    command: update ? "update" : "create",
    author:
      fields.valet ||
      fields.valetname ||
      request.maid ||
      fields.maid ||
      fields.maidname ||
      "",
    date: fields.date || "",
    title: fields.filename || "",
    folder: fields.folder || "",
    content: fields.content ?? "",
    tag: fields.tag || "",
    target: fields.target ?? "",
    replace: fields.replace,
  };
}

export function readLegacyDailyNote(source: string): DailyNoteDisplay {
  const contentStart = /^[\t ]*Content:[\t ]*/im.exec(source);
  const headers = contentStart ? source.slice(0, contentStart.index) : "";
  const args: Record<string, string> = {};
  for (const match of headers.matchAll(
    /^[\t ]*(Maid|Valet|Date|fileName|folder|Tag):[\t ]*([^\r\n]*)/gim
  ))
    args[match[1]] = match[2].trim();
  args.Content = contentStart
    ? source.slice(contentStart.index + contentStart[0].length)
    : source;
  return resolveDailyNoteDisplay({
    tool_name: "DailyNote",
    command: "create",
    args,
  })!;
}
