// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { CanvasFileDraft } from "../fileDraft";
import type { CanvasFileSnapshot } from "@/shared/canvas/files";
const file: CanvasFileSnapshot = {
  canvasId: "cp_20261109_abc123",
  path: "index.html",
  content: "old",
  revision: "initial",
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
it("continues edits made during saving using the exact accepted receipt, while isolating a remote refresh", async () => {
  const first = deferred<{ candidateId: string; file: CanvasFileSnapshot }>();
  const save = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockImplementation(async (snapshot, content) => ({
      candidateId: "second",
      file: { ...snapshot, content, revision: "second" },
    }));
  const draft = new CanvasFileDraft(file, save);
  draft.content = "first";
  const saving = draft.save();
  draft.content = "second";
  draft.observe({ ...file, content: "remote", revision: "remote" });
  first.resolve({
    candidateId: "first",
    file: { ...file, content: "first", revision: "accepted" },
  });
  expect(await saving).toBe(true);
  expect(save.mock.calls[1][0].revision).toBe("accepted");
  expect(draft.content).toBe("second");
  expect(draft.dirty).toBe(false);
});
it("retains the command after a lost receipt and saves newer input only after that same command is confirmed", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("connection lost"))
    .mockImplementation(async (snapshot, content) => ({
      candidateId: "saved",
      file: { ...snapshot, content, revision: content },
    }));
  const draft = new CanvasFileDraft(file, save);
  draft.content = "first";
  expect(await draft.save()).toBe(false);
  draft.content = "newer";
  draft.observe({ ...file, content: "remote", revision: "remote" });
  expect(draft.content).toBe("newer");
  expect(draft.dirty).toBe(true);
  expect(await draft.save()).toBe(true);
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
  expect(save.mock.calls[2][0].revision).toBe("first");
  expect(save.mock.calls[2][1]).toBe("newer");
});
it("keeps a conflicting draft and another file isolated, while clean buffers follow remote versions", async () => {
  const writer = vi.fn().mockRejectedValue(new Error("file conflict"));
  const draft = new CanvasFileDraft(file, writer),
    other = new CanvasFileDraft({ ...file, path: "style.css" }, writer);
  draft.content = "local";
  draft.observe({ ...file, content: "external", revision: "external" });
  expect(draft.content).toBe("local");
  expect(draft.error).toBeTruthy();
  other.observe({
    ...file,
    path: "index.html",
    content: "wrong",
    revision: "wrong",
  });
  expect(other.content).toBe("old");
  other.observe({
    ...file,
    path: "style.css",
    content: "new",
    revision: "new",
  });
  expect(other.content).toBe("new");
  expect(await draft.save()).toBe(false);
  expect(writer.mock.calls[0][0].revision).toBe("initial");
});
