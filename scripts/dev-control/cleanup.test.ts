// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanupDevCaches } from "./cleanup";
import { acquireInstanceLock } from "./discovery";

let root: string;
const hour = 3600_000;
const future = () => Date.now() + 96 * hour;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "aio-dev-cleanup-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
function fixture(...parts: string[]) {
  const file = path.join(root, ...parts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "sample");
  return file;
}

it("expires individual launches while keeping an active sibling and recently edited profiles", async () => {
  const data = ".dev-data/dev-control/data/demo";
  const shots = ".dev-data/dev-control/artifacts";
  const startupId = randomUUID();
  const old = randomUUID();
  const active = fixture(data, startupId, "db");
  const activeShot = fixture(shots, startupId, "screenshot.png");
  const stale = fixture(data, old, "db");
  const staleShot = fixture(shots, old, "screenshot.png");
  const changed = fixture(data, randomUUID(), "profile", "db");
  const saved = fixture(".dev-data/saved-instances/demo", old, "db");
  const now = future();
  const recent = new Date(now - 71 * hour);
  fs.utimesSync(changed, recent, recent);
  await cleanupDevCaches(root, [{ instanceId: "demo", startupId }], now);
  expect(fs.existsSync(stale)).toBe(false);
  expect(fs.existsSync(staleShot)).toBe(false);
  for (const file of [active, activeShot, changed, saved])
    expect(fs.existsSync(file), file).toBe(true);
});

it("respects an Electron launcher reservation even before its descriptor is published", async () => {
  const id = `cleanup-${randomUUID()}`;
  const app = fixture(".dev-data/electron/instances", id, "app/main.cjs");
  const daily = fixture(".dev-data/electron/app/main.cjs");
  const release = await acquireInstanceLock(id);
  try {
    await cleanupDevCaches(root, [], future());
    expect(fs.existsSync(app)).toBe(true);
  } finally {
    release();
  }
  await cleanupDevCaches(root, [], future());
  expect(fs.existsSync(app)).toBe(false);
  expect(fs.existsSync(daily)).toBe(true);
});

it("skips redirected storage and only unlinks expired test addons of exited processes", async () => {
  const external = fixture("elsewhere/demo", randomUUID(), "db");
  const control = path.join(root, ".dev-data/dev-control");
  fs.mkdirSync(control, { recursive: true });
  fs.symlinkSync(
    path.join(root, "elsewhere"),
    path.join(control, "data"),
    "junction"
  );
  const addon = "native-runtime/knowledge-addon.node";
  const active = fixture(
    ".tmp/backend-file-metadata",
    String(process.pid),
    addon
  );
  const stale = fixture(".tmp/electron-file-metadata/1999999999", addon);
  const extra = fixture(".tmp/electron-file-metadata/1999999999/notes.txt");
  await cleanupDevCaches(root, [], future());
  expect(fs.existsSync(stale)).toBe(false);
  for (const file of [external, active, extra])
    expect(fs.existsSync(file), file).toBe(true);
});
