// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { distilleryNetworkOptions } from "../../background-runtime/web-distillery/network-settings";
let root: string, file: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-distillery-network-"));
  await fs.mkdir(path.join(root, "app-settings"));
  file = path.join(root, "app-settings/settings.json");
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));
it("projects saved proxy modes without exposing unrelated settings", async () => {
  expect(await distilleryNetworkOptions(root)).toEqual({ mode: "system" });
  for (const proxy of [
    { mode: "system" },
    { mode: "none" },
    { mode: "custom", customUrl: "socks5://127.0.0.1:7897" },
  ]) {
    await fs.writeFile(
      file,
      JSON.stringify({ proxy, unrelated: "private-fixture" })
    );
    expect(await distilleryNetworkOptions(root)).toEqual(proxy);
  }
});
it("rejects malformed or unsafe saved proxy settings rather than silently rerouting requests", async () => {
  for (const value of [
    "broken-private-fixture",
    JSON.stringify({
      proxy: { mode: "custom", customUrl: "file:///private-fixture" },
    }),
    JSON.stringify({
      proxy: { mode: "custom", customUrl: "http://localhost:1234\r\nInjected" },
    }),
    " ".repeat(4 * 1024 ** 2 + 1),
  ]) {
    await fs.writeFile(file, value);
    const error = await distilleryNetworkOptions(root).catch((error) => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).not.toContain("private-fixture");
  }
});
