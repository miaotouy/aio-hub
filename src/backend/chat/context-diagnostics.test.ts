// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ChatContextDiagnostics } from "./context-diagnostics";
import type { PipelineContext } from "../../shared/chat/pipeline/types";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-context-log-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
const context = {
  index: { id: "session" },
  agentConfig: { id: "agent", profileId: "profile", modelId: "model" },
} as PipelineContext;
const event = {
  processorId: "asset-resolver",
  level: "error" as const,
  message: "attachment failed",
};

it("persists nested causes while masking media and credentials", async () => {
  const cause = new Error(
    "decoder data:image/png;base64,abcd Bearer private-credential api_key=another-credential"
  );
  const error = Object.assign(new Error("图片解码失败"), { cause });
  new ChatContextDiagnostics(root).record(context, event, error);
  const text = await fs.readFile(
    path.join(root, "logs/chat-context.log"),
    "utf8"
  );
  const record = JSON.parse(text);
  expect(record.error.cause.message).toContain("decoder");
  expect(record.error.cause.stack).toEqual(expect.any(String));
  expect(record.error.cause.message).toContain("[media omitted]");
  expect(text).not.toContain("private-credential");
  expect(text).not.toContain("another-credential");
});

it("rotates the context log and keeps only its previous file", async () => {
  const file = path.join(root, "logs/chat-context.log");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "x".repeat(2 * 1024 * 1024));
  await fs.writeFile(file + ".1", "older log");
  new ChatContextDiagnostics(root).record(context, event);
  expect((await fs.stat(file + ".1")).size).toBe(2 * 1024 * 1024);
  expect(JSON.parse(await fs.readFile(file, "utf8"))).toMatchObject({
    sessionId: "session",
    level: "error",
  });
});
