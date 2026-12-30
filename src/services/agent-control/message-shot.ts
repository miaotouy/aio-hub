// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import type { ControlCommand } from "./protocol";
import { sensitiveSelector } from "./redact";
import { shotError as fail, startShot } from "./shot-transfer";

type Row = { id: string; role: string };
export type WakeTargetGetter = () => Promise<{
  anchor?: string;
  agentId?: string | null;
  revision?: number;
}>;
interface View {
  session: () => string | undefined;
  rows: () => Row[];
  target?: WakeTargetGetter;
  render: (
    ids: string[],
    width: number,
    scale: number
  ) => Promise<HTMLCanvasElement>;
}
const views = new Map<HTMLElement, View>();
export function registerChatView(root: HTMLElement, view: View) {
  views.set(root, view);
  return () => views.delete(root);
}
function current() {
  const matches = [...views].filter(
    ([root, v]) =>
      root.isConnected &&
      root.getClientRects().length &&
      getComputedStyle(root).visibility === "visible" &&
      !root.closest(sensitiveSelector) &&
      v.session()
  );
  if (matches.length !== 1) fail("CHAT_REQUIRED");
  return matches[0][1];
}
export async function currentWakeTarget() {
  const view = current();
  const sessionId = view.session();
  const target = await view.target?.();
  if (current() !== view || sessionId !== view.session()) fail("CHAT_REQUIRED");
  if (!target?.anchor || !target.agentId || !target.revision)
    fail("CHAT_REQUIRED");
  return { sessionId, ...target };
}
export function selectRows(rows: Row[], c: ControlCommand) {
  const index = (s: string) =>
    s === "last"
      ? rows.length - 1
      : s === "assistant" || s === "user"
        ? rows.map((r) => r.role).lastIndexOf(s)
        : rows.findIndex((r) => r.id === s);
  const start = index(c.message ?? "last");
  const end = c.through === undefined ? start : index(c.through);
  if (start < 0 || end < start || end - start >= 20) fail("BAD_SELECTION");
  return rows.slice(start, end + 1).map((r) => r.id);
}
export async function messageControl(
  c: ControlCommand,
  signal: AbortSignal,
  expiresAt: number
) {
  const view = current();
  const session = view.session()!;
  const rows = view
    .rows()
    .filter((r) => r.role === "assistant" || r.role === "user")
    .map(({ id, role }) => ({ id, role }));
  if (c.op === "messages") {
    const end = Math.max(
      0,
      rows.length - Math.max(0, Math.trunc(c.offset ?? 0))
    );
    return {
      total: rows.length,
      messages: rows.slice(
        Math.max(
          0,
          end - Math.min(500, Math.max(1, Math.trunc(c.limit ?? 50)))
        ),
        end
      ),
    };
  }
  const { width = 720, scale = 2 } = c;
  if (
    !Number.isInteger(width) ||
    width < 480 ||
    width > 1280 ||
    ![1, 2, 3].includes(scale)
  )
    fail("BAD_SIZE");
  const ids = selectRows(rows, c);
  const canvas = await view.render(ids, width, scale);
  if (signal.aborted || Date.now() >= expiresAt) fail("COMMAND_TIMEOUT");
  if (
    current() !== view ||
    view.session() !== session ||
    !ids.every((id) => view.rows().some((r) => r.id === id))
  )
    fail("CHAT_REQUIRED");
  const first = startShot(
    canvas.toDataURL("image/png").split(",")[1],
    () => current() === view && view.session() === session
  );
  return { ...first, width: canvas.width, height: canvas.height, ids };
}
