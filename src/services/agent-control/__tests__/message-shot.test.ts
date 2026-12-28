// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { it, expect, vi } from "vitest";
import {
  messageControl,
  registerChatView,
  selectRows,
  clearShot,
} from "../message-shot";
import type { ControlCommand } from "../protocol";
const rows = [
  { id: "a", role: "assistant", content: "private" },
  { id: "b", role: "user" },
];
it("defaults to one and only selects forward ranges", () => {
  const op = "message-shot";
  expect(selectRows(rows, { op })).toEqual(["b"]);
  expect(
    selectRows(rows, { op, message: "assistant", through: "last" })
  ).toEqual(["a", "b"]);
  expect(() => selectRows(rows, { op, message: "b", through: "a" })).toThrow();
  expect(() => selectRows(rows, { op, message: "gone" })).toThrow();
});
it("lists metadata only and expires page access on session switch", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  vi.spyOn(root, "getClientRects").mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
  const run = (c: ControlCommand) =>
    messageControl(c, new AbortController().signal, Date.now() + 30000);
  const data = "ABCDEFG".repeat(160000);
  async function startShot() {
    const first = await run({ op: "message-shot" });
    if (!("next" in first) || first.next === null)
      throw Error("Expected a paginated screenshot");
    return {
      first,
      nextPage: { op: "shot-page", ref: first.id, offset: first.next },
    };
  }
  let session = "one";
  const off = registerChatView(root, {
    session: () => session,
    rows: () => [...rows, { role: "tool", id: "t", content: "raw" }],
    render: async () =>
      Object.assign(document.createElement("canvas"), {
        toDataURL: () => "data:image/png;base64," + data,
      }),
  });
  try {
    expect(await run({ op: "messages", offset: 1 })).toEqual({
      total: 2,
      messages: [{ id: "a", role: "assistant" }],
    });
    const { first, nextPage } = await startShot();
    const tail = await run(nextPage);
    if (!("chunks" in tail)) throw Error("Expected screenshot data");
    expect(tail.next).toBeNull();
    expect(first.chunks.join("") + tail.chunks.join("")).toBe(data);

    const pending = await startShot();
    session = "two";
    await expect(run(pending.nextPage)).rejects.toThrow("SHOT_EXPIRED");
  } finally {
    off();
    clearShot();
    root.remove();
  }
  await expect(run({ op: "messages" })).rejects.toThrow("CHAT_REQUIRED");
});
