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
    path.basename(root).startsWith("aio-channel-lock-")
  )
    await fs.rm(root, { recursive: true, force: true });
});
it("allows channel configuration and key state transactions to overlap without releasing each other's ownership", async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-channel-lock-"));
  const configuration = new NodeConfigurationStorage(root);
  const keys = new NodeKeyStateStorage(root);
  let entered!: () => void, release!: () => void;
  const acquired = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = configuration.transaction(async (check) => {
    entered();
    await held;
    await check();
    await configuration.writeAtomic("profiles.json", "fixture-profile");
    return "configuration saved";
  });
  try {
    await acquired;
    await keys.transaction(async (check) => {
      await check();
      await keys.writeAtomic("key-states.json", "fixture-key-state");
    });
  } finally {
    release();
  }
  await expect(first).resolves.toBe("configuration saved");
  expect(await configuration.readOptional("profiles.json")).toBe(
    "fixture-profile"
  );
  expect(await keys.readOptional("key-states.json")).toBe("fixture-key-state");
  await expect(
    configuration.transaction(async (check) => {
      await check();
    })
  ).resolves.toBeUndefined();
});
