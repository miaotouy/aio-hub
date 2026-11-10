// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
const { restore } = vi.hoisted(() => ({ restore: vi.fn() }));
vi.mock("../agentPrivateAssetClient", () => ({
  restoreAgentPrivateAssets: restore,
}));
import { restoreImportedAgentAssets } from "../agentImportedAssetService";
beforeEach(() => {
  restore.mockReset();
});
it("applies backend patches to the captured snapshot while keeping prose and caller state intact", async () => {
  const source = {
    icon: "avatar.png",
    assets: [{ path: "assets/pic.png" }],
    description: "assets/pic.png",
    plugin: { icon: "avatar.png" },
  };
  const files = { "assets/avatar.png": new Uint8Array([1]).buffer };
  let finish!: (value: unknown) => void;
  restore.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const pending = restoreImportedAgentAssets(source, files, "target");
  source.icon = "new selection.png";
  finish({
    directory: "assets/batch",
    changes: [
      {
        slot: "icon",
        expected: "avatar.png",
        value: "appdata://agent-manager/agents/target/assets/batch/avatar.png",
      },
    ],
  });
  const restored = await pending;
  expect(restore).toHaveBeenCalledWith(
    "target",
    expect.objectContaining({ icon: "avatar.png" }),
    files
  );
  expect(restored.icon).toContain("/assets/batch/avatar.png");
  expect(restored.description).toBe(source.description);
  expect(restored.plugin).toEqual(source.plugin);
  expect(source.icon).toBe("new selection.png");
});
it("rejects invalid or conflicting resource patches and propagates backend failures", async () => {
  for (const changes of [
    [{ slot: "description", expected: "avatar.png", value: "replacement" }],
    [{ slot: "icon", expected: "other.png", value: "replacement" }],
    [
      { slot: "icon", expected: "avatar.png", value: "x" },
      { slot: "icon", expected: "avatar.png", value: "y" },
    ],
  ]) {
    restore.mockResolvedValue({ changes });
    await expect(
      restoreImportedAgentAssets(
        { icon: "avatar.png", description: "avatar.png" },
        {},
        "target"
      )
    ).rejects.toThrow("资产引用已变化");
  }
  restore.mockRejectedValue(Error("disk full"));
  await expect(
    restoreImportedAgentAssets({ icon: "avatar.png" }, {}, "target")
  ).rejects.toThrow("disk full");
});
