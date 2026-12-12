// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { createFileQueue, type BatchRow } from "../fileQueue";
import { createFileTranslator, type FileOptions } from "../fileTranslation";

function row(id: string): BatchRow {
  return {
    id,
    path: id,
    name: `${id}.txt`,
    size: 0,
    output: `out/${id}`,
    status: "waiting",
    done: 0,
    total: 0,
  };
}
const options: FileOptions = {
  channel: {
    id: "a",
    profileId: "local",
    modelId: "model",
    displayName: "model",
  },
  sourceLang: "auto",
  targetLang: "English",
  basePrompt: "{text}",
  temperature: 0,
  chunkSize: 7,
  getMaxTokens: () => 512,
  translateChannel: async (text) => ({
    channelId: "a",
    channelName: "model",
    content: text.trim().toUpperCase(),
    status: "completed",
    isStreaming: false,
  }),
};

describe("translation files", () => {
  it("preserves blank lines and spaces at chunk boundaries", async () => {
    const file = row("sample");
    const result = await createFileTranslator(options)(
      file,
      "  one\r\n\r\ntwo   three\r\n",
      new AbortController().signal
    );
    expect(file.total).toBeGreaterThan(1);
    expect(result).toBe("  ONE\r\n\r\nTWO   THREE\r\n");
  });
  it("rejects incomplete model output before saving and continues with the next file", async () => {
    const save = vi.fn(async (r: BatchRow) => r.output);
    const queue = createFileQueue({ read: async (r) => r.id, save });
    const files = [row("a"), row("b"), row("c")];
    const translate = createFileTranslator({
      ...options,
      translateChannel: async (t, c, p) => ({
        ...(await options.translateChannel(t, c, p)),
        finishReason: t === "a" ? "length" : "stop",
        content: t === "b" ? " " : "text",
      }),
    });
    await queue.run(files, translate, new AbortController().signal);
    expect(files.map((f) => f.status)).toEqual(["failed", "failed", "saved"]);
    expect(save).toHaveBeenCalledTimes(1);
  });
  it("limits concurrent files, drops late translations after stop and keeps a save already in progress", async () => {
    const controller = new AbortController();
    const rows = [row("a"), row("b"), row("c")];
    const queue = createFileQueue({
      read: async (r) => r.id,
      save: async (r) => {
        controller.abort();
        return r.output;
      },
    });
    await queue.run(
      rows,
      async (r, s) => {
        if (r.id === "b") await Promise.resolve();
        return s;
      },
      controller.signal
    );
    expect(rows.map((r) => r.status)).toEqual(["saved", "stopped", "waiting"]);
  });
  it("suspends new work after a write error and retries the original result without model calls", async () => {
    const rows = [row("a"), row("b"), row("c")];
    const translate = vi.fn(async () => "translated");
    let diskFull = true;
    const queue = createFileQueue({
      read: async (r) => r.id,
      save: async (r, text) => {
        if (diskFull) throw new Error("full");
        return r.output + text;
      },
    });
    await queue.run(rows, translate, new AbortController().signal);
    expect(rows.map((r) => r.status)).toEqual([
      "pendingSave",
      "pendingSave",
      "waiting",
    ]);
    diskFull = false;
    rows[0].output = "new/";
    await queue.resave(rows[0]);
    expect(rows[0].output).toBe("new/translated");
    expect(translate).toHaveBeenCalledTimes(2);
  });
});
