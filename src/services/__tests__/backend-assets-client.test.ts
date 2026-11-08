// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
const call = vi.hoisted(() => vi.fn());
vi.mock("../background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: { call },
}));
import { invokeAsset } from "../backend-assets-client";
beforeEach(() => call.mockReset());
it("sends reads as ephemeral queries and normalizes native bytes for durable management writes", async () => {
  call.mockResolvedValueOnce({ totalAssets: 0 });
  expect(await invokeAsset("get_asset_stats")).toEqual({ totalAssets: 0 });
  expect(call).toHaveBeenLastCalledWith(
    "tools.query",
    { toolId: "asset-manager", method: "get_asset_stats", args: {} },
    120000
  );
  call
    .mockResolvedValueOnce({ id: "task" })
    .mockResolvedValueOnce({
      snapshot: { id: "task", status: "completed", result: { id: "asset" } },
      cursor: {},
    });
  const bytes = new Uint8Array([0, 128, 255]);
  expect(
    await invokeAsset(
      "import_asset_from_bytes",
      { bytes, originalName: "fixture.bin", options: undefined },
      { operationId: "replay-fixture" }
    )
  ).toEqual({ id: "asset" });
  expect(call).toHaveBeenNthCalledWith(
    2,
    "tools.submit",
    {
      toolId: "asset-manager",
      method: "import_asset_from_bytes",
      operationId: "replay-fixture",
      args: { bytes: [0, 128, 255], originalName: "fixture.bin" },
    },
    120000
  );
  expect(Array.from(bytes)).toEqual([0, 128, 255]);
});
