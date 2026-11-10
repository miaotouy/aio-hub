// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  submit: vi.fn(),
  findTask: vi.fn(),
  waitForTask: vi.fn(),
  cancelAndDrain: vi.fn(),
}));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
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
  for (const f of Object.values(mocks)) f.mockReset();
  mocks.query.mockImplementation(async (_t, m) =>
    m === "beginUpload"
      ? { token: "batch" }
      : m === "appendUpload"
        ? { offset: 3 }
        : null
  );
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
  const chunks = mocks.query.mock.calls.filter((c) => c[1] === "appendUpload");
  expect(chunks).toHaveLength(1);
  expect(atob(chunks[0][2].data)).toBe(String.fromCharCode(1, 2, 3));
  const submit = mocks.submit.mock.calls[0][0];
  expect(submit).toMatchObject({
    toolId: "agent-imports",
    method: "import",
    args: {
      token: "batch",
      entries: [
        { files: [{ path: "assets/a.bin", offset: 0, size: 2 }] },
        { files: [{ path: "assets/b.bin", offset: 0, size: 1 }] },
      ],
    },
  });
  expect(submit.args.owner).toMatch(/^import-/);
  expect(mocks.query.mock.calls[0][2]).toMatchObject({
    agentId: submit.args.owner,
    fileName: "agent-import.bin",
    size: 3,
  });
});
it("recovers a lost accepted batch response using the original operation identity", async () => {
  mocks.submit.mockRejectedValue(Error("lost response"));
  mocks.findTask.mockResolvedValue({ id: "task" });
  mocks.query.mockImplementation(async (_t, m) =>
    m === "beginUpload"
      ? { token: "batch" }
      : m === "appendUpload"
        ? { offset: 2 }
        : null
  );
  await importAgentsInBackground([input()]);
  expect(mocks.findTask).toHaveBeenCalledWith(
    mocks.submit.mock.calls[0][0].operationId
  );
  expect(mocks.submit).toHaveBeenCalledOnce();
  expect(mocks.query.mock.calls.some((c) => c[1] === "discardUpload")).toBe(
    false
  );
});
