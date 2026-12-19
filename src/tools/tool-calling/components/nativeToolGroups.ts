// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { ContextPreviewData } from "@/shared/chat/context";
import type {
  NativeToolDeclaration,
  NativeToolMethodSource,
} from "@/shared/tool-calling/native-declarations";

type MethodUsage = NonNullable<ContextPreviewData["nativeToolDetails"]>[number];
export interface NativeToolGroup {
  id: string;
  name: string;
  methods: Array<{ declaration: NativeToolDeclaration; name: string }>;
  tokenCount?: number;
  charCount?: number;
}

export function groupNativeToolDeclarations(
  declarations: NativeToolDeclaration[],
  details: (MethodUsage | NativeToolMethodSource)[] = []
): NativeToolGroup[] {
  const counts = new Map(details.map((item) => [item.name, item]));
  const groups = new Map<string, NativeToolGroup>();
  for (const declaration of declarations) {
    const usage = counts.get(declaration.function.name);
    const label =
      declaration.function.description?.split("\n")[0] ||
      declaration.function.name;
    // Older preview snapshots carry the builder's "tool / method" label only.
    const separator = label.indexOf(" / ");
    const toolName =
      usage?.toolName ||
      (separator >= 0 ? label.slice(0, separator) : "其他工具");
    const id = usage?.toolId ? `tool:${usage.toolId}` : `label:${toolName}`;
    let group = groups.get(id);
    if (!group) {
      group = { id, name: toolName, methods: [], tokenCount: 0, charCount: 0 };
      groups.set(id, group);
    }
    const prefix = `${toolName} / `;
    group.methods.push({
      declaration,
      name:
        usage?.methodName ||
        (label.startsWith(prefix) ? label.slice(prefix.length) : label),
    });
    group.tokenCount =
      group.tokenCount !== undefined && usage && "tokenCount" in usage
        ? group.tokenCount + usage.tokenCount
        : undefined;
    group.charCount =
      group.charCount !== undefined && usage && "charCount" in usage
        ? group.charCount + usage.charCount
        : undefined;
  }
  return [...groups.values()];
}
