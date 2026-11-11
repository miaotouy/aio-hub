// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  query: vi.fn(),
  submit: vi.fn(),
  findTask: vi.fn(),
  waitForTask: vi.fn(),
  cancelAndDrain: vi.fn(),
}));
const files = vi.hoisted(() => ({
  mkdir: vi.fn(),
  writeFile: vi.fn(),
  remove: vi.fn(),
}));
const log = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("@/utils/logger", () => ({ createModuleLogger: () => log }));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
vi.mock("@/platform/native/fs", () => files);
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/utils/appPath", () => ({ getAppConfigDir: async () => "C:/data" }));
import { importAgentsInBackground } from "./agentImportClient";
const input = () => ({
  mode: "create" as const,
  name: "Imported",
  profileId: "p",
  modelId: "m",
  config: { name: "Imported" },
  worldbooks: [],
  assets: { "assets/a.bin": new Uint8Array([1, 2]).buffer },
});
beforeEach(() => {
  log.warn.mockReset();
  for (const f of [...Object.values(mocks), ...Object.values(files)])
    f.mockReset();
  files.remove.mockResolvedValue(undefined);
  mocks.submit.mockResolvedValue({ id: "task" });
  mocks.waitForTask.mockResolvedValue({
    status: "completed",
    result: { saved: [{ id: "saved" }], failed: [] },
  });
});
it("bundles multiple Agent inputs once with per-Agent byte offsets and one durable batch", async () => {
  const first = input(),
    second = {
      ...input(),
      name: "Second",
      assets: { "assets\\b.bin": new Uint8Array([3]).buffer },
    };
  const output = await importAgentsInBackground([first, second]);
  expect(output.saved[0].id).toBe("saved");
  expect(files.writeFile).toHaveBeenCalledOnce();
  expect(Array.from(files.writeFile.mock.calls[0][1])).toEqual([1, 2, 3]);
  const submit = mocks.submit.mock.calls[0][0];
  expect(submit).toMatchObject({
    toolId: "agent-imports",
    method: "import",
    args: {
      source: { kind: "path", path: files.writeFile.mock.calls[0][0] },
      entries: [
        { files: [{ path: "assets/a.bin", offset: 0, size: 2 }] },
        { files: [{ path: "assets/b.bin", offset: 0, size: 1 }] },
      ],
    },
  });
});
it("recovers a lost accepted batch response using the original operation identity", async () => {
  mocks.submit.mockRejectedValue(Error("lost response"));
  mocks.findTask.mockResolvedValue({ id: "task" });
  await importAgentsInBackground([input()]);
  expect(mocks.findTask).toHaveBeenCalledWith(
    mocks.submit.mock.calls[0][0].operationId
  );
  expect(mocks.submit).toHaveBeenCalledOnce();
  expect(files.remove).not.toHaveBeenCalled();
  expect(files.writeFile).toHaveBeenCalledOnce();
});

it("cleans the bundled input when the Agent batch is rejected before acceptance", async () => {
  const rejection = Error("tool disabled");
  mocks.submit.mockRejectedValue(rejection);
  mocks.findTask.mockResolvedValue(null);
  await expect(importAgentsInBackground([input()])).rejects.toBe(rejection);
  expect(files.remove).toHaveBeenCalledExactlyOnceWith(
    files.writeFile.mock.calls[0][0]
  );
});
