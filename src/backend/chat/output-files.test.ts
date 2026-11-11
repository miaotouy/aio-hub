// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import {
  CHAT_OUTPUT_TOOL,
  CHAT_OUTPUT_INPUT_DIRECTORY,
  CHAT_OUTPUT_MAX_BYTES,
} from "../../shared/runtime/chat-outputs";
let home: string,
  root: string,
  external: string,
  runtime: BackgroundRuntimeServices;
const client = () =>
  createBackendToolsClient({
    call: async (method, payload) => {
      const response = await runtime.dispatch(
        {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: crypto.randomUUID(),
          method,
          payload,
        },
        {}
      );
      if (!response.ok)
        throw Object.assign(Error(response.error?.message), response.error);
      return response.result as never;
    },
  });
const stage = async (bytes: string | Uint8Array) => {
  const source = path.join(
    root,
    CHAT_OUTPUT_INPUT_DIRECTORY,
    crypto.randomUUID() + ".bin"
  );
  await fs.writeFile(source, bytes);
  return source;
};
const submit = (
  source: string,
  destination = path.join(external, "saved.txt"),
  operationId = crypto.randomUUID()
) =>
  client().submit({
    toolId: CHAT_OUTPUT_TOOL,
    method: "save",
    operationId,
    args: { source, destination },
  });
async function settled(id: string) {
  const task = await client().waitForTask(id);
  await client().cancelAndDrain(id);
  return task;
}
beforeEach(async () => {
  home = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-chat-outputs-"))
  );
  root = path.join(home, "app");
  external = path.join(home, "external");
  await fs.mkdir(root);
  await fs.mkdir(external);
  await fs.mkdir(path.join(root, "llm-chat/sessions"), { recursive: true });
  await fs.writeFile(
    path.join(root, "llm-chat/sessions/broken.json"),
    "{broken"
  );
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await runtime.shutdown();
  if (
    path.dirname(home) !== os.tmpdir() ||
    !path.basename(home).startsWith("aio-chat-outputs-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(home, { recursive: true, force: true });
});
// Public RPC contracts: exact bytes, independent observers, private input release and durable operation replay.
it("saves text and PNG bytes through another observer and replays a completed operation after restart", async () => {
  const variants = [
    Buffer.from("固定草稿\r\n😀"),
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]),
  ];
  for (const [index, bytes] of variants.entries()) {
    const source = await stage(bytes),
      destination = path.join(external, String(index)),
      operationId = crypto.randomUUID();
    const accepted = await submit(source, destination, operationId);
    const task = await settled(accepted.id);
    expect(task).toMatchObject({
      status: "completed",
      result: { path: destination, bytes: bytes.length },
    });
    expect(await fs.readFile(destination)).toEqual(bytes);
    await expect(fs.stat(source)).rejects.toMatchObject({ code: "ENOENT" });
    expect(task.requestSummary).toBeNull();
    if (index === 1) {
      await runtime.shutdown();
      runtime = new BackgroundRuntimeServices(root);
      await runtime.backend!.initialize();
      await fs.writeFile(destination, "用户后续编辑");
      expect((await submit(source, destination, operationId)).id).toBe(
        accepted.id
      );
      expect(await fs.readFile(destination, "utf8")).toBe("用户后续编辑");
    }
  }
});
function holdInput(source: string) {
  let release!: () => void, enter!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    ready = new Promise<void>((r) => (enter = r));
  const original = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    if (args[0] === source) {
      enter();
      await gate;
    }
    return original(...args);
  });
  return { ready, release };
}
it("keeps cancelled input until the physical read exits and preserves the existing target", async () => {
  const source = await stage("accepted"),
    destination = path.join(external, "existing");
  await fs.writeFile(destination, "original");
  const hold = holdInput(source),
    accepted = await submit(source, destination);
  await hold.ready;
  let drained = false;
  const draining = client()
    .cancelAndDrain(accepted.id)
    .then(() => {
      drained = true;
    });
  try {
    await client().cancel(accepted.id);
    expect(drained).toBe(false);
    expect(await fs.readFile(source, "utf8")).toBe("accepted");
  } finally {
    hold.release();
  }
  await draining;
  expect((await client().read(accepted.id)).snapshot.status).toBe("cancelled");
  expect(await fs.readFile(destination, "utf8")).toBe("original");
  await expect(fs.stat(source)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readdir(external)).toEqual(["existing"]);
});
it("rejects a concurrently changed destination without overwriting it and releases failed input", async () => {
  const source = await stage("snapshot"),
    destination = path.join(external, "existing");
  await fs.writeFile(destination, "original");
  const hold = holdInput(source),
    accepted = await submit(source, destination);
  await hold.ready;
  try {
    await fs.writeFile(destination, "external update");
  } finally {
    hold.release();
  }
  expect(await settled(accepted.id)).toMatchObject({
    status: "failed",
    error: { code: "EXPORT_TARGET_CHANGED" },
  });
  expect(await fs.readFile(destination, "utf8")).toBe("external update");
  await expect(fs.stat(source)).rejects.toMatchObject({ code: "ENOENT" });
});
it("protects application files, refuses unrelated input paths and bounds staged input size", async () => {
  const source = await stage("snapshot"),
    protectedTarget = path.join(root, "config.json");
  await fs.writeFile(protectedTarget, "private config");
  expect(
    await settled((await submit(source, protectedTarget)).id)
  ).toMatchObject({ status: "failed", error: { code: "EXPORT_PATH_INVALID" } });
  expect(await fs.readFile(protectedTarget, "utf8")).toBe("private config");
  await expect(fs.stat(source)).rejects.toMatchObject({ code: "ENOENT" });
  const unrelated = path.join(external, "original");
  await fs.writeFile(unrelated, "keep");
  await expect(submit(unrelated)).rejects.toMatchObject({
    code: "CHAT_OUTPUT_INVALID",
  });
  expect(await fs.readFile(unrelated, "utf8")).toBe("keep");
  const large = await stage("");
  await fs.truncate(large, CHAT_OUTPUT_MAX_BYTES + 1);
  await expect(submit(large)).rejects.toMatchObject({
    code: "EXPORT_TOO_LARGE",
  });
});
it("exports the repository diagnostic envelope and only sweeps recognized private inputs at restart", async () => {
  const entries = await runtime.backend!.sessions.diagnostics();
  expect(entries.length).toBeGreaterThan(0);
  const destination = path.join(external, "diagnostics.json");
  const accepted = await client().submit({
    toolId: CHAT_OUTPUT_TOOL,
    method: "diagnostics",
    operationId: crypto.randomUUID(),
    args: { destination },
  });
  expect((await settled(accepted.id)).status).toBe("completed");
  expect(await fs.readFile(destination, "utf8")).toBe(
    JSON.stringify({ version: 1, entries }, null, 2)
  );
  const stale = await stage("orphaned");
  const unknown = path.join(path.dirname(stale), "user-note.txt");
  await fs.writeFile(unknown, "keep");
  await runtime.shutdown();
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  await expect(fs.stat(stale)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readFile(unknown, "utf8")).toBe("keep");
});

// Acceptance fixes the private input version even when publication starts later.
it("rejects staged content changed after acceptance without publishing replacement bytes", async () => {
  const source = await stage("fixed draft"),
    destination = path.join(external, "unchanged");
  await fs.writeFile(destination, "original");
  const hold = holdInput(source),
    accepted = await submit(source, destination);
  await hold.ready;
  try {
    await fs.writeFile(source, "later draft");
  } finally {
    hold.release();
  }
  expect(await settled(accepted.id)).toMatchObject({
    status: "failed",
    error: { code: "CHAT_OUTPUT_INVALID" },
  });
  expect(await fs.readFile(destination, "utf8")).toBe("original");
  await expect(fs.stat(source)).rejects.toMatchObject({ code: "ENOENT" });
});
