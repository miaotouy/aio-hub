// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, it, expect } from "vitest";
import { VcpHistory } from "./history";
import type { VcpMessage } from "../../shared/vcp/messages";
let root: string, history: VcpHistory;
const file = () => path.join(root, "vcp-connector/messages.json");
const message = (content: string): VcpMessage =>
  ({ type: "vcp_log", timestamp: Date.now(), data: { content } }) as VcpMessage;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-vcp-history-"));
  await fs.mkdir(path.dirname(file()));
  history = new VcpHistory(root, () => {});
});
afterEach(async () => {
  await history.shutdown();
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
});
it("flushes retained messages on exit, backs up legacy bytes once and replays clear receipts across restart", async () => {
  const original =
    "\uFEFF" +
    JSON.stringify({ list: [message("old")], future: { keep: true } });
  await fs.writeFile(file(), original);
  await history.initialize();
  await history.append(message("new"), 1);
  await history.shutdown();
  const backups = path.join(root, "vcp-connector/backups");
  const names = await fs.readdir(backups);
  expect(names).toHaveLength(1);
  expect(await fs.readFile(path.join(backups, names[0]), "utf8")).toBe(
    original
  );
  const stored = JSON.parse(await fs.readFile(file(), "utf8"));
  expect(stored).toMatchObject({
    future: { keep: true },
    list: [{ data: { content: "new" } }],
  });
  history = new VcpHistory(root, () => {});
  await history.initialize();
  const id = crypto.randomUUID(),
    sequence = history.sequence;
  const receipt = await history.clear(id, sequence);
  await history.append(message("after clear"), 10);
  await history.shutdown();
  history = new VcpHistory(root, () => {});
  await history.initialize();
  expect(await history.clear(id, sequence)).toEqual(receipt);
  expect(history.messages).toHaveLength(1);
  expect(await fs.readdir(backups)).toEqual(names);
  if (process.platform !== "win32")
    expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
});
it("keeps corrupt bytes recoverable, can retry loading, and refuses a competing physical owner", async () => {
  await fs.writeFile(file(), "{broken");
  await expect(history.initialize()).rejects.toMatchObject({
    code: "VCP_HISTORY_INVALID",
  });
  expect(history.error).toBeTruthy();
  expect(await fs.readFile(file(), "utf8")).toBe("{broken");
  await fs.writeFile(file(), JSON.stringify({ list: [] }));
  await history.initialize();
  expect(history.error).toBe("");
  const second = new VcpHistory(root, () => {});
  try {
    await expect(second.initialize()).rejects.toMatchObject({
      code: "VCP_RUNTIME_IN_USE",
    });
  } finally {
    await second.shutdown();
  }
});
it("clear is compare-and-swap and external writes are preserved", async () => {
  await history.append(message("one"), 10);
  const before = history.sequence;
  await history.append(message("two"), 10);
  await expect(
    history.clear(crypto.randomUUID(), before)
  ).rejects.toMatchObject({ code: "VCP_HISTORY_CONFLICT" });
  await fs.writeFile(file(), "external edit");
  await expect(
    history.clear(crypto.randomUUID(), history.sequence)
  ).rejects.toMatchObject({ code: "VCP_HISTORY_CONFLICT" });
  expect(await fs.readFile(file(), "utf8")).toBe("external edit");
  // The rejected physical write remains dirty and shutdown reports the same conflict.
  await expect(history.shutdown()).rejects.toMatchObject({
    code: "VCP_HISTORY_CONFLICT",
  });
});
