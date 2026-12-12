// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatSessionIndex } from "@/shared/chat/session";

export const sessionListTime = (session: ChatSessionIndex) =>
  session.lastUserMessageAt ?? session.createdAt;

export const compareSessionRecency = (
  a: ChatSessionIndex,
  b: ChatSessionIndex
) =>
  Date.parse(sessionListTime(b)) - Date.parse(sessionListTime(a)) ||
  Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
  a.id.localeCompare(b.id);

export const sessionNavigationTitle = (session: ChatSessionIndex) =>
  session.subAgent?.defaultName === session.name
    ? session.subAgent.title || session.name
    : session.name;

export function buildSessionNavigation(sessions: ChatSessionIndex[]) {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const parent = new Map<string, string>();
  for (const session of sessions) {
    const id = session.subAgent?.parentSessionId;
    if (id && byId.has(id)) parent.set(session.id, id);
  }
  // Every cycle member is treated as unowned; valid descendants can still be shown.
  const visited = new Set<string>();
  for (const id of byId.keys()) {
    const path = new Set<string>();
    let cursor: string | undefined = id;
    while (cursor && !visited.has(cursor) && !path.has(cursor)) {
      path.add(cursor);
      cursor = parent.get(cursor);
    }
    while (cursor && path.has(cursor)) {
      const next = parent.get(cursor);
      parent.delete(cursor);
      cursor = next;
    }
    for (const item of path) visited.add(item);
  }
  const children = new Map<string, ChatSessionIndex[]>();
  for (const [id, owner] of parent) {
    const siblings = children.get(owner) ?? [];
    siblings.push(byId.get(id)!);
    children.set(owner, siblings);
  }
  return { byId, parent, children };
}

type Navigation = ReturnType<typeof buildSessionNavigation>;
export function sessionAncestors(navigation: Navigation, id: string) {
  const ancestors: string[] = [];
  for (
    let owner = navigation.parent.get(id);
    owner;
    owner = navigation.parent.get(owner)
  )
    ancestors.push(owner);
  return ancestors;
}

export function sessionRootId(navigation: Navigation, id: string) {
  const ancestors = sessionAncestors(navigation, id);
  return ancestors[ancestors.length - 1] ?? id;
}

export interface ChildActivity {
  running: number;
  approvals: number;
}
export const CHILD_PAGE_SIZE = 5;
const idle: ChildActivity = { running: 0, approvals: 0 };

export type SessionNavigationRow =
  | {
      key: string;
      kind: "session";
      session: ChatSessionIndex;
      depth: number;
      pathOnly: boolean;
      childCount: number;
      expanded: boolean;
      activity: ChildActivity;
    }
  | {
      key: string;
      kind: "more";
      parentId: string;
      depth: number;
      remaining: number;
    };

export function flattenSessionNavigation(options: {
  navigation: Navigation;
  sortedSessions: ChatSessionIndex[];
  matches: Set<string>;
  filtering: boolean;
  expanded: ReadonlySet<string>;
  limits: ReadonlyMap<string, number>;
  activity: ReadonlyMap<string, ChildActivity>;
}) {
  const {
    navigation,
    sortedSessions,
    matches,
    filtering,
    expanded,
    limits,
    activity,
  } = options;
  const included = new Set(matches);
  if (filtering)
    for (const id of matches) {
      for (
        let owner = navigation.parent.get(id);
        owner && !included.has(owner);
        owner = navigation.parent.get(owner)
      )
        included.add(owner);
    }
  const activityByParent = new Map<string, ChildActivity>();
  for (const [id, value] of activity) {
    if (!included.has(id)) continue;
    for (const owner of sessionAncestors(navigation, id)) {
      const total = activityByParent.get(owner) ?? { ...idle };
      total.running += value.running;
      total.approvals += value.approvals;
      activityByParent.set(owner, total);
    }
  }
  const roots = sortedSessions.filter(
    (session) => !navigation.parent.has(session.id)
  );
  const visibleRoots = roots.filter((session) => included.has(session.id));
  const rows: SessionNavigationRow[] = [];
  const pending: (
    | { session: ChatSessionIndex; depth: number }
    | Extract<SessionNavigationRow, { kind: "more" }>
  )[] = visibleRoots.map((session) => ({ session, depth: 0 })).reverse();
  while (pending.length) {
    const item = pending.pop()!;
    if ("kind" in item) {
      rows.push(item);
      continue;
    }
    const { session, depth } = item;
    const siblings = navigation.children.get(session.id) ?? [];
    const eligible = siblings.filter((child) => included.has(child.id));
    const open = eligible.length > 0 && (filtering || expanded.has(session.id));
    rows.push({
      key: `session:${session.id}`,
      kind: "session",
      session,
      depth,
      pathOnly: !matches.has(session.id),
      childCount: filtering ? eligible.length : siblings.length,
      expanded: open,
      activity: activityByParent.get(session.id) ?? idle,
    });
    if (!open) continue;
    const active = (child: ChatSessionIndex) => {
      const value = activity.get(child.id) ?? idle;
      return value.running + value.approvals > 0 ? 1 : 0;
    };
    const lastActive = (child: ChatSessionIndex) =>
      Math.max(
        Date.parse(sessionListTime(child)) || 0,
        Date.parse(child.subAgent?.lastUsedAt ?? "") || 0
      );
    eligible.sort(
      (a, b) => active(b) - active(a) || lastActive(b) - lastActive(a)
    );
    const limit = filtering
      ? eligible.length
      : (limits.get(session.id) ?? CHILD_PAGE_SIZE);
    if (eligible.length > limit)
      pending.push({
        key: `more:${session.id}`,
        kind: "more",
        parentId: session.id,
        depth: depth + 1,
        remaining: eligible.length - limit,
      });
    for (let i = Math.min(limit, eligible.length) - 1; i >= 0; i--)
      pending.push({ session: eligible[i], depth: depth + 1 });
  }
  return {
    rows,
    totalRoots: roots.length,
    matchingRoots: visibleRoots.filter((root) => matches.has(root.id)).length,
  };
}
