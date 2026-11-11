// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  JsonDocumentFile,
  JsonSettingsRepository,
  dataObject,
} from "./json-document";
let root: string;
const owners: { shutdown(): Promise<void> }[] = [];
const file = () => path.join(root, "settings/config.json");
const document = (limit?: number) => {
  const owner = new JsonDocumentFile({
    root,
    file: "settings/config.json",
    code: "FIXTURE",
    label: "设置",
    limit,
  });
  owners.push(owner);
  return owner;
};
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-json-contract-"));
});
afterEach(async () => {
  await Promise.allSettled(owners.splice(0).map((owner) => owner.shutdown()));
  await fs.rm(root, { recursive: true, force: true });
});
it("reads defaults without filesystem writes and strips ignored old metadata only on an ordinary save", async () => {
  const owner = new JsonSettingsRepository({
    root,
    file: "settings/config.json",
    code: "FIXTURE",
    label: "设置",
    normalize: (value: unknown) => {
      if (
        !dataObject(value) ||
        (value.enabled !== undefined && typeof value.enabled !== "boolean")
      )
        throw Error("invalid");
      return { enabled: value.enabled ?? true };
    },
  });
  owners.push(owner);
  const defaults = await owner.read();
  expect(defaults.config).toEqual({ enabled: true });
  expect(await fs.readdir(root)).toEqual([]);
  const raw =
    '\uFEFF{ "enabled":true, "future":{"keep":1}, "__oldBackend":{"version":99,"operations":"old data"} }\r\n';
  await fs.mkdir(path.dirname(file()));
  await fs.writeFile(file(), raw);
  expect(await owner.read()).toEqual(defaults);
  expect(await fs.readFile(file(), "utf8")).toBe(raw);
  const result = await owner.save({
    operationId: crypto.randomUUID(),
    expectedRevision: defaults.revision,
    config: { enabled: false },
  });
  expect(JSON.parse(await fs.readFile(file(), "utf8"))).toEqual({
    enabled: false,
    future: { keep: 1 },
    version: "1.0.0",
  });
  expect((await owner.read()).revision).toBe(result.revision);
});
it("rejects external byte edits during a transaction without overwriting those bytes", async () => {
  const owner = document(64);
  await fs.mkdir(path.dirname(file()));
  for (const external of ['{ "value": 1 }\r\n', "{broken", "x".repeat(65)]) {
    await fs.writeFile(file(), '{"value":1}');
    await expect(
      owner.transact(async () => {
        await fs.writeFile(file(), external);
        return { result: null, next: { value: 2 } };
      })
    ).rejects.toMatchObject({ code: "FIXTURE_CONFLICT" });
    expect(await fs.readFile(file(), "utf8")).toBe(external);
  }
  await fs.writeFile(file(), '{"value":1}');
  expect(
    await owner.transact((value) => ({
      result: value.value,
      next: { value: 3 },
    }))
  ).toBe(1);
});
it("bounds the actual document and remains usable after repairing an oversized source", async () => {
  const owner = document(64);
  await fs.mkdir(path.dirname(file()));
  const source = JSON.stringify({ data: "x".repeat(64) });
  await fs.writeFile(file(), source);
  await expect(owner.read()).rejects.toMatchObject({ code: "FIXTURE_INVALID" });
  expect(await fs.readFile(file(), "utf8")).toBe(source);
  await fs.writeFile(file(), '{"data":"ok"}');
  expect((await owner.read()).value).toEqual({ data: "ok" });
});
it("drains accepted writes during shutdown and refuses later requests", async () => {
  const owner = document();
  let release!: () => void, enter!: () => void;
  const gate = new Promise<void>((done) => (release = done)),
    entered = new Promise<void>((done) => (enter = done));
  const first = owner.transact(async () => {
    enter();
    await gate;
    return { result: "first", next: { value: 1 } };
  });
  await entered;
  const second = owner.transact((value) => ({
    result: value.value,
    next: { value: 2 },
  }));
  const closing = owner.shutdown();
  await expect(owner.read()).rejects.toMatchObject({ code: "FIXTURE_STOPPED" });
  release();
  expect(await first).toBe("first");
  expect(await second).toBe(1);
  await closing;
  expect(JSON.parse(await fs.readFile(file(), "utf8"))).toEqual({ value: 2 });
});
