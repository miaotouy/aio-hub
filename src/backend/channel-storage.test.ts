// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  NodeConfigurationStorage,
  NodeKeyStateStorage,
} from "../background-runtime/host/configuration-storage";
let root: string;
afterEach(async () => {
  if (
    root &&
    path.dirname(root) === path.resolve(os.tmpdir()) &&
    path.basename(root).startsWith("aio-channel-queue-")
  )
    await fs.rm(root, { recursive: true, force: true });
});
it("serializes channel configuration owners while independent key-state transactions proceed", async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-channel-queue-"));
  const configuration = new NodeConfigurationStorage(root);
  const keys = new NodeKeyStateStorage(root);
  let entered!: () => void, release!: () => void;
  const acquired = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = configuration.transaction(async () => {
    entered();
    await held;
    await configuration.writeAtomic("profiles.json", "fixture-profile");
    return "configuration saved";
  });
  await acquired;
  let queuedFinished = false;
  const queued = new NodeConfigurationStorage(root).transaction(async () => {
    await configuration.writeAtomic("profiles.json", "next-profile");
    queuedFinished = true;
  });
  try {
    await keys.transaction(async () => {
      await keys.writeAtomic("key-states.json", "fixture-key-state");
    });
    expect(queuedFinished).toBe(false);
  } finally {
    release();
  }
  await expect(first).resolves.toBe("configuration saved");
  await queued;
  expect(await configuration.readOptional("profiles.json")).toBe(
    "next-profile"
  );
  expect(await keys.readOptional("key-states.json")).toBe("fixture-key-state");
});
