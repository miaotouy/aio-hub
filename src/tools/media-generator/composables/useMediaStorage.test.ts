// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  scanFails: false,
  reads: 0,
  writes: 0,
  writeFails: false,
}));
vi.mock("@/platform/core/env", () => ({ hasNativeRuntimeMarker: () => true }));
vi.mock("@/utils/appPath", () => ({ getAppConfigDir: async () => "C:/audit" }));
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/platform/native/core", () => ({
  invoke: async (cmd: string, args: { path: string }) =>
    cmd === "path_exists"
      ? disk.files.has(args.path) || !args.path.endsWith(".json")
      : disk.files.get(args.path),
}));
vi.mock("@/platform/native/fs", () => ({
  exists: async (path: string) =>
    disk.files.has(path) || !path.endsWith(".json"),
  mkdir: async () => {},
  readTextFile: async (path: string) => {
    disk.reads++;
    if (!disk.files.has(path)) throw Error("missing");
    return disk.files.get(path)!;
  },
  writeTextFile: async (path: string, content: string) => {
    if (disk.writeFails) throw Error("write failed");
    disk.writes++;
    disk.files.set(path, content);
  },
  readDir: async () => {
    if (disk.scanFails) throw Error("directory temporarily unreadable");
    return [];
  },
  remove: async (path: string) => {
    disk.files.delete(path);
  },
  rename: async (from: string, to: string) => {
    disk.files.set(to, disk.files.get(from)!);
    disk.files.delete(from);
  },
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/tools/media-generator/config", () => ({
  DEFAULT_MEDIA_GENERATOR_SETTINGS: {},
}));
import { useMediaStorage } from "./useMediaStorage";
import type { GenerationSession } from "../types";

beforeEach(() => {
  disk.files.clear();
  disk.scanFails = false;
  disk.reads = disk.writes = 0;
  disk.writeFails = false;
});
it("skips unchanged saves without reading the file and retries failed writes", async () => {
  const storage = useMediaStorage();
  const session = {
    id: "s1",
    nodes: {},
    inputPrompt: "first",
  } as unknown as GenerationSession;
  await storage.saveSession(session);
  await storage.saveSession(session);
  expect(disk.writes).toBe(1);
  expect(disk.reads).toBe(0);
  session.inputPrompt = "second";
  disk.writeFails = true;
  await expect(storage.saveSession(session)).rejects.toThrow("write failed");
  disk.writeFails = false;
  await storage.saveSession(session);
  expect(disk.writes).toBe(2);
  expect(disk.reads).toBe(0);
});
it("preserves input attachments through lazy load and subsequent persistence", async () => {
  const session = {
    id: "s1",
    nodes: {},
    inputAttachments: [{ id: "asset1" }],
    inputPrompt: "draft",
  };
  disk.files.set(
    "C:/audit/media-generator/sessions/s1.json",
    JSON.stringify(session)
  );
  const storage = useMediaStorage();
  expect((await storage.loadSession("s1"))?.inputAttachments).toHaveLength(1);
  const detail = await storage.loadSessionDetail("s1");
  expect(detail?.inputAttachments).toEqual(session.inputAttachments);
  await storage.persistSession(
    { ...session, ...detail } as unknown as GenerationSession,
    "s1"
  );
  expect((await storage.loadSession("s1"))?.inputAttachments).toEqual(
    session.inputAttachments
  );
});
it("keeps the accepted index visible and unchanged after a failed directory scan", async () => {
  disk.files.set(
    "C:/audit/media-generator/sessions-index.json",
    JSON.stringify({
      version: "1.0.0",
      currentSessionId: "s1",
      sessions: [{ id: "s1", name: "kept" }],
    })
  );
  disk.scanFails = true;
  const before = disk.files.get("C:/audit/media-generator/sessions-index.json");
  expect((await useMediaStorage().loadSessionsIndex()).sessions).toEqual([
    { id: "s1", name: "kept" },
  ]);
  expect(disk.files.get("C:/audit/media-generator/sessions-index.json")).toBe(
    before
  );
});
it("preserves a corrupt index when persisting the next session", async () => {
  const filename = "C:/audit/media-generator/sessions-index.json";
  disk.files.set(filename, "{corrupt original");
  await expect(
    useMediaStorage().persistSession(
      { id: "s2", nodes: {} } as unknown as GenerationSession,
      "s2"
    )
  ).rejects.toThrow();
  expect(disk.files.get(filename)).toBe("{corrupt original");
});
