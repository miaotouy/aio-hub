// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export type ChatPanelType = "parameters" | "companion";
export interface ChatPanelDescriptor {
  id: string;
  type: ChatPanelType;
  sourceSessionId: string;
  childSessionId?: string;
  taskId?: string;
  title?: string;
  placement: "pane" | "pip";
  windowLabel?: string;
  scrollTop?: number;
}
export interface ChatSessionWorkspace {
  panels: ChatPanelDescriptor[];
  activeView: string;
}
export interface ChatWorkspaceUi {
  revealRequest: number;
  sessions: Record<string, ChatSessionWorkspace>;
  expanded: boolean;
  preferredWidth: number;
}
export type ChatWorkspaceAction =
  | { kind: "open"; panel: ChatPanelDescriptor }
  | { kind: "activate" | "close"; sessionId: string; panelId: string }
  | { kind: "start"; sessionId: string }
  | { kind: "expand"; expanded: boolean }
  | { kind: "width"; width: number }
  | { kind: "reorder"; sessionId: string; panelIds: string[] }
  | {
      kind: "place";
      sessionId: string;
      panelId: string;
      placement: "pane" | "pip";
      windowLabel?: string;
      scrollTop?: number;
    }
  | { kind: "reading"; sessionId: string; panelId: string; scrollTop: number };

export const START_VIEW = "start";
export const MIN_PANE_WIDTH = 360;
export const panelId = (type: ChatPanelType, childSessionId?: string) =>
  type === "parameters" ? "parameters" : `companion:${childSessionId}`;
export const createWorkspaceUi = (): ChatWorkspaceUi => ({
  sessions: {},
  expanded: false,
  preferredWidth: 420,
  revealRequest: 0,
});
export const clampPaneWidth = (width: number) =>
  Number.isFinite(width) ? Math.max(MIN_PANE_WIDTH, width) : 420;

/** Changes describe views only. Closing a view never touches a session or task. */
export function applyWorkspaceAction(
  state: ChatWorkspaceUi,
  action: ChatWorkspaceAction
): void {
  const pipTarget =
    action.kind === "open" && action.panel.placement === "pip"
      ? action.panel
      : action.kind === "place" && action.placement === "pip"
        ? action
        : null;
  if (pipTarget) {
    for (const session of Object.values(state.sessions)) {
      for (const panel of session.panels) {
        if (
          panel.placement === "pip" &&
          panel.windowLabel === pipTarget.windowLabel
        )
          panel.placement = "pane";
      }
    }
  }
  if (
    action.kind === "open" ||
    action.kind === "start" ||
    action.kind === "activate" ||
    (action.kind === "place" && action.placement === "pane") ||
    (action.kind === "expand" && action.expanded)
  )
    state.revealRequest++;
  if (action.kind === "expand") {
    state.expanded = action.expanded;
    return;
  }
  if (action.kind === "width") {
    state.preferredWidth = clampPaneWidth(action.width);
    return;
  }
  const sessionId =
    action.kind === "open" ? action.panel.sourceSessionId : action.sessionId;
  const session = (state.sessions[sessionId] ??= {
    panels: [],
    activeView: START_VIEW,
  });
  if (action.kind === "open") {
    const incoming = {
      ...action.panel,
      id: panelId(action.panel.type, action.panel.childSessionId),
    };
    const existing = session.panels.find((p) => p.id === incoming.id);
    if (existing) {
      if (existing.taskId !== incoming.taskId) existing.scrollTop = undefined;
      Object.assign(existing, incoming);
    } else session.panels.push(incoming);
    if (incoming.placement === "pane") {
      session.activeView = incoming.id;
      state.expanded = true;
    }
  } else if (action.kind === "start") {
    session.activeView = START_VIEW;
    state.expanded = true;
  } else if (action.kind === "reorder") {
    const order = new Map(action.panelIds.map((id, index) => [id, index]));
    session.panels.sort(
      (a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity)
    );
  } else {
    const index = session.panels.findIndex((p) => p.id === action.panelId);
    const panel = session.panels[index];
    if (!panel) return;
    if (action.kind === "close") session.panels.splice(index, 1);
    if (action.kind === "activate" && panel.placement === "pane") {
      session.activeView = panel.id;
      state.expanded = true;
    }
    if (action.kind === "reading") panel.scrollTop = action.scrollTop;
    if (action.kind === "place") {
      panel.placement = action.placement;
      panel.windowLabel = action.windowLabel;
      if (action.scrollTop !== undefined) panel.scrollTop = action.scrollTop;
      if (panel.placement === "pane") {
        session.activeView = panel.id;
        state.expanded = true;
      }
    }
  }
  if (
    !session.panels.some(
      (p) => p.id === session.activeView && p.placement === "pane"
    )
  )
    session.activeView = START_VIEW;
}
