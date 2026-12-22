// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  applyWorkspaceAction,
  createWorkspaceUi,
  visibleWorkspace,
  type ChatPanelDescriptor,
} from "../../../types/workspace";
const panel = (
  childSessionId: string,
  taskId = "task",
  sourceSessionId = "parent"
): ChatPanelDescriptor => ({
  id: `companion:${childSessionId}`,
  type: "companion",
  sourceSessionId,
  childSessionId,
  taskId,
  placement: "pane",
});
describe("聊天工作区视图状态", () => {
  it("打开参数后随会话切换，关闭后各会话仍保留自己的任务标签", () => {
    const state = createWorkspaceUi();
    applyWorkspaceAction(state, { kind: "open", panel: panel("child") });
    applyWorkspaceAction(state, {
      kind: "open",
      panel: {
        id: "parameters",
        type: "parameters",
        placement: "pane",
        sourceSessionId: "other",
      },
    });
    for (const session of ["other", "parent", "draft", "parent"]) {
      const view = visibleWorkspace(state, session);
      expect(view.activeView).toBe("parameters");
      expect(view.panels.map((p) => p.id)).toEqual(
        session === "parent"
          ? ["parameters", "companion:child"]
          : ["parameters"]
      );
    }
    applyWorkspaceAction(state, {
      kind: "close",
      sessionId: "parent",
      panelId: "parameters",
    });
    expect(visibleWorkspace(state, "other")).toEqual({
      panels: [],
      activeView: "start",
    });
    expect(visibleWorkspace(state, "parent").activeView).toBe(
      "companion:child"
    );
  });
  it("同一子会话去重，更新任务定位，同时保留其他标签与来源会话选择", () => {
    const state = createWorkspaceUi();
    applyWorkspaceAction(state, { kind: "open", panel: panel("a") });
    applyWorkspaceAction(state, { kind: "open", panel: panel("b") });
    applyWorkspaceAction(state, {
      kind: "reading",
      sessionId: "parent",
      panelId: "companion:a",
      scrollTop: 150,
    });
    applyWorkspaceAction(state, {
      kind: "open",
      panel: panel("a", "second-task"),
    });
    applyWorkspaceAction(state, {
      kind: "open",
      panel: panel("a", "other-task", "other-parent"),
    });
    expect(state.sessions.parent.panels).toHaveLength(2);
    expect(state.sessions.parent.activeView).toBe("companion:a");
    expect(state.sessions.parent.panels[0]).toMatchObject({
      taskId: "second-task",
      scrollTop: undefined,
    });
    expect(state.sessions["other-parent"].panels[0].taskId).toBe("other-task");
  });
  it("工作区从草稿打开后随当前会话显示，并与参数页独立切换和关闭", () => {
    const state = createWorkspaceUi();
    applyWorkspaceAction(state, { kind: "open", panel: panel("child") });
    for (const type of ["workspace", "parameters", "workspace"] as const) {
      applyWorkspaceAction(state, {
        kind: "open",
        panel: { id: type, type, placement: "pane", sourceSessionId: "draft" },
      });
    }
    applyWorkspaceAction(state, {
      kind: "reorder",
      sessionId: "parent",
      panelIds: ["parameters", "workspace", "companion:child"],
    });

    // The detached view consumes the serialized workspace state.
    const syncedState = JSON.parse(JSON.stringify(state));
    for (const session of ["draft", "parent", "other"]) {
      const view = visibleWorkspace(syncedState, session);
      expect(view.activeView).toBe("workspace");
      expect(view.panels.map((p) => p.id)).toEqual(
        session === "parent"
          ? ["parameters", "workspace", "companion:child"]
          : ["parameters", "workspace"]
      );
    }
    applyWorkspaceAction(syncedState, {
      kind: "activate",
      sessionId: "parent",
      panelId: "parameters",
    });
    applyWorkspaceAction(syncedState, {
      kind: "close",
      sessionId: "parent",
      panelId: "workspace",
    });
    expect(visibleWorkspace(syncedState, "other").activeView).toBe(
      "parameters"
    );
    expect(
      visibleWorkspace(syncedState, "parent").panels.map((p) => p.id)
    ).toEqual(["parameters", "companion:child"]);
  });
  it("重复进入起始页和收起保留标签，关闭最后一页回到起始页", () => {
    const state = createWorkspaceUi();
    applyWorkspaceAction(state, { kind: "open", panel: panel("a") });
    applyWorkspaceAction(state, { kind: "start", sessionId: "parent" });
    applyWorkspaceAction(state, { kind: "start", sessionId: "parent" });
    expect(state.sessions.parent.panels).toHaveLength(1);
    applyWorkspaceAction(state, {
      kind: "activate",
      sessionId: "parent",
      panelId: "companion:a",
    });
    applyWorkspaceAction(state, { kind: "expand", expanded: false });
    expect(state.sessions.parent.activeView).toBe("companion:a");
    applyWorkspaceAction(state, {
      kind: "close",
      sessionId: "parent",
      panelId: "companion:a",
    });
    expect(state.sessions.parent).toEqual({ activeView: "start", panels: [] });
  });
  it("序列化后的状态可继续排序和 PiP 移交，阅读位置随实例转移", () => {
    let state = createWorkspaceUi();
    applyWorkspaceAction(state, { kind: "open", panel: panel("a") });
    applyWorkspaceAction(state, { kind: "open", panel: panel("b") });
    state = JSON.parse(JSON.stringify(state));
    applyWorkspaceAction(state, {
      kind: "reorder",
      sessionId: "parent",
      panelIds: ["companion:b", "companion:a"],
    });
    applyWorkspaceAction(state, {
      kind: "place",
      sessionId: "parent",
      panelId: "companion:b",
      placement: "pip",
      windowLabel: "main",
      scrollTop: 210,
    });
    expect(state.sessions.parent.activeView).toBe("start");
    applyWorkspaceAction(state, {
      kind: "place",
      sessionId: "parent",
      panelId: "companion:a",
      placement: "pip",
      windowLabel: "main",
    });
    expect(state.sessions.parent.panels[0]).toMatchObject({
      placement: "pane",
      scrollTop: 210,
    });
    applyWorkspaceAction(state, {
      kind: "place",
      sessionId: "parent",
      panelId: "companion:b",
      placement: "pane",
    });
    expect(state.sessions.parent.activeView).toBe("companion:b");
    expect(state.sessions.parent.panels.map((item) => item.id)).toEqual([
      "companion:b",
      "companion:a",
    ]);
  });
  it("保留宽屏下设定的功能区宽度，并校正无效或过窄的宽度", () => {
    const state = createWorkspaceUi();
    applyWorkspaceAction(state, { kind: "width", width: 150 });
    expect(state.preferredWidth).toBe(360);
    applyWorkspaceAction(state, { kind: "width", width: 1200 });
    expect(state.preferredWidth).toBe(1200);
    applyWorkspaceAction(state, { kind: "expand", expanded: false });
    expect(state.preferredWidth).toBe(1200);
    applyWorkspaceAction(state, { kind: "width", width: Number.NaN });
    expect(state.preferredWidth).toBe(420);
  });
});
