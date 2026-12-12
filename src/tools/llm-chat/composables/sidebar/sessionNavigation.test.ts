// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import type { ChatSessionIndex } from "@/shared/chat/session";
import {
  buildSessionNavigation,
  flattenSessionNavigation,
  sessionAncestors,
  sessionNavigationTitle,
} from "./sessionNavigation";

const session = (
  id: string,
  parentSessionId?: string,
  day = 1
): ChatSessionIndex => ({
  id,
  name: id,
  messageCount: 0,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-09T00:00:00Z",
  lastUserMessageAt: `2026-11-0${day}T00:00:00Z`,
  ...(parentSessionId !== undefined
    ? {
        subAgent: {
          parentSessionId,
          agentId: "worker",
          title: id,
          defaultName: id,
          lastUsedAt: "2026-11-01T00:00:00Z",
        },
      }
    : {}),
});

it("keeps top-level order and shows active children before newer history without changing collapsed counts", () => {
  const sessions = [
    session("other"),
    session("root"),
    ...Array.from({ length: 6 }, (_, i) =>
      session(`child-${i}`, "root", i + 1)
    ),
  ];
  const navigation = buildSessionNavigation(sessions);
  const expanded = new Set<string>();
  const options = {
    navigation,
    sortedSessions: sessions,
    matches: new Set(navigation.byId.keys()),
    filtering: false,
    expanded,
    limits: new Map(),
    activity: new Map([["child-0", { running: 0, approvals: 1 }]]),
  };
  const collapsed = flattenSessionNavigation(options);
  expect(collapsed.rows.map((row) => row.key)).toEqual([
    "session:other",
    "session:root",
  ]);
  expect(collapsed.rows[1]).toMatchObject({
    childCount: 6,
    activity: { approvals: 1 },
  });
  expanded.add("root");
  const open = flattenSessionNavigation(options);
  expect(open.rows.map((row) => row.key)).toEqual([
    "session:other",
    "session:root",
    "session:child-0",
    "session:child-5",
    "session:child-4",
    "session:child-3",
    "session:child-2",
    "more:root",
  ]);
  expect(open.rows[open.rows.length - 1]).toMatchObject({ remaining: 1 });
  expect([open.matchingRoots, open.totalRoots]).toEqual([2, 2]);
});

it("includes the full path to a nested hit without changing branch expansion, and promotes unowned rows", () => {
  const sessions = [
    session("root"),
    session("child", "root"),
    session("grandchild", "child"),
    session("target", "grandchild"),
    session("orphan", "missing"),
    session("a", "b"),
    session("b", "a"),
  ];
  const navigation = buildSessionNavigation(sessions);
  const options = {
    navigation,
    sortedSessions: sessions,
    expanded: new Set<string>(),
    limits: new Map(),
    activity: new Map(),
  };
  const filtered = flattenSessionNavigation({
    ...options,
    matches: new Set(["target"]),
    filtering: true,
  });
  expect(sessionAncestors(navigation, "target")).toEqual([
    "grandchild",
    "child",
    "root",
  ]);
  expect(filtered.rows).toMatchObject([
    { key: "session:root", pathOnly: true },
    { key: "session:child", pathOnly: true },
    { key: "session:grandchild", pathOnly: true },
    { key: "session:target", depth: 3, pathOnly: false },
  ]);
  expect([filtered.matchingRoots, filtered.totalRoots]).toEqual([0, 4]);
  expect(
    flattenSessionNavigation({
      ...options,
      matches: new Set(navigation.byId.keys()),
      filtering: false,
    }).rows.map((row) => row.key)
  ).toEqual(["session:root", "session:orphan", "session:a", "session:b"]);
});

it("uses the stored default title comparison and preserves a user rename", () => {
  const child = session("child", "root");
  child.subAgent!.defaultName = child.name = "子智能体：原名";
  child.subAgent!.title = "调查任务";
  expect(sessionNavigationTitle(child)).toBe("调查任务");
  expect(sessionNavigationTitle({ ...child, name: "我的备注" })).toBe(
    "我的备注"
  );
});
