// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getCurrentWindow } from "@/platform/native/window";
import type { ChatSessionDetail } from "@/shared/chat/session";
interface ViewState {
  currentSessionId?: string | null;
  sessions: Record<
    string,
    { leaf: string; children: Record<string, string>; followTail?: boolean }
  >;
}
let memory: ViewState | undefined;
const key = () => {
  let label = "main";
  try {
    label = getCurrentWindow().label;
  } catch {
    /* Browser fallback. */
  }
  return "aiohub.chat.reading." + label;
};
function read(): ViewState {
  if (memory) return memory;
  try {
    const value = JSON.parse(localStorage.getItem(key()) ?? "null");
    if (
      value &&
      value.sessions &&
      typeof value.sessions === "object" &&
      !Array.isArray(value.sessions)
    ) {
      value.sessions = Object.assign(Object.create(null), value.sessions);
      return (memory = value);
    }
  } catch {
    /* Keep the reading view usable when local storage is unavailable. */
  }
  return (memory = { sessions: Object.create(null) });
}
function write() {
  try {
    localStorage.setItem(key(), JSON.stringify(read()));
  } catch {
    /* Content acceptance is independent of local reading preferences. */
  }
}
export const sessionViews = {
  selection(fallback: string | null) {
    return read().currentSessionId === undefined
      ? fallback
      : read().currentSessionId!;
  },
  select(id: string | null) {
    read().currentSessionId = id;
    write();
  },
  remember(detail: ChatSessionDetail) {
    const children: Record<string, string> = Object.create(null);
    for (const node of Object.values(detail.nodes))
      if (node.lastSelectedChildId)
        children[node.id] = node.lastSelectedChildId;
    read().sessions[detail.id] = {
      leaf: detail.activeLeafId,
      children,
      followTail: detail.nodes[detail.activeLeafId]?.childrenIds.length === 0,
    };
    write();
  },
  restore(detail: ChatSessionDetail) {
    const saved = Object.prototype.hasOwnProperty.call(
      read().sessions,
      detail.id
    )
      ? read().sessions[detail.id]
      : undefined;
    if (!saved || !saved.children || typeof saved.children !== "object") return;
    if (detail.nodes[saved.leaf]) {
      let ancestor: string | null = detail.activeLeafId;
      if (saved.followTail)
        while (ancestor && ancestor !== saved.leaf)
          ancestor = detail.nodes[ancestor]?.parentId ?? null;
      if (!saved.followTail || ancestor !== saved.leaf)
        detail.activeLeafId = saved.leaf;
    }
    for (const [id, child] of Object.entries(saved.children))
      if (detail.nodes[id]?.childrenIds.includes(child))
        detail.nodes[id].lastSelectedChildId = child;
  },
  remove(id: string) {
    delete read().sessions[id];
    if (read().currentSessionId === id) read().currentSessionId = null;
    write();
  },
};
