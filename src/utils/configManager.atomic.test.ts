// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import { ConfigManager } from "./configManager";
const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  writeFailure: false,
  renameFailure: false,
}));
vi.mock("@/platform/core/env", () => ({ hasNativeRuntimeMarker: () => true }));
vi.mock("./appPath", () => ({ getAppConfigDir: async () => "C:/data" }));
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/platform/native/core", () => ({
  invoke: async (command: string, args: any) =>
    command === "path_exists" ? true : disk.files.get(args.path),
}));
vi.mock("@/platform/native/fs", () => ({
  writeTextFile: async (path: string, content: string) => {
    disk.files.set(path, disk.writeFailure ? content.slice(0, 5) : content);
    if (disk.writeFailure) throw Error("write failed");
  },
  rename: async (from: string, to: string) => {
    if (disk.renameFailure) throw Error("rename failed");
    disk.files.set(to, disk.files.get(from)!);
    disk.files.delete(from);
  },
  remove: async (path: string) => {
    disk.files.delete(path);
  },
}));
vi.mock("./logger", () => ({
  createModuleLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock("./errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
const filename = "C:/data/transcription/commands.json";
const manager = () =>
  new ConfigManager({
    moduleName: "transcription",
    fileName: "commands.json",
    atomicSave: true,
    createDefault: () => ({ commands: [] as string[] }),
  });
beforeEach(() => {
  disk.files.clear();
  disk.writeFailure = false;
  disk.renameFailure = false;
});
it.each(["writeFailure", "renameFailure"] as const)(
  "preserves the last accepted command file after %s",
  async (failure) => {
    const config = manager();
    await config.save({ commands: ["accepted"] });
    const original = disk.files.get(filename);
    disk[failure] = true;
    await expect(config.save({ commands: ["new"] })).rejects.toThrow("failed");
    expect(disk.files.get(filename)).toBe(original);
    expect([...disk.files.keys()]).toEqual([filename]);
    expect((await manager().load({ throwOnError: true })).commands).toEqual([
      "accepted",
    ]);
  }
);
it("replaces an existing file with a complete readable command set", async () => {
  const config = manager();
  await config.save({ commands: ["first"] });
  await config.save({ commands: ["replacement 中文"] });
  expect((await manager().load({ throwOnError: true })).commands).toEqual([
    "replacement 中文",
  ]);
  expect([...disk.files.keys()]).toEqual([filename]);
});
it("refuses a partial update when the existing configuration cannot be parsed", async () => {
  disk.files.set(filename, "{unreadable original");
  await expect(manager().update({ commands: ["new"] })).rejects.toThrow();
  expect(disk.files.get(filename)).toBe("{unreadable original");
  expect([...disk.files.keys()]).toEqual([filename]);
});
