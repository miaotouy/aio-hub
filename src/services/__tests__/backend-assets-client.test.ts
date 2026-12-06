// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
const call = vi.hoisted(() => vi.fn());
const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock("@/utils/base64", () => ({
  convertArrayBufferToBase64: async (bytes: Uint8Array) => {
    const encoded = btoa(String.fromCharCode(...bytes));
    // Match the production worker's transfer of its input buffer.
    structuredClone(bytes, { transfer: [bytes.buffer] });
    return encoded;
  },
}));
vi.mock("@/utils/logger", () => ({ createModuleLogger: () => logger }));
vi.mock("../background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: { call },
}));
import { invokeAsset } from "../backend-assets-client";
beforeEach(() => {
  call.mockReset();
  vi.clearAllMocks();
});
it("sends reads as ephemeral queries and normalizes small byte inputs without a worker", async () => {
  call.mockResolvedValueOnce({ totalAssets: 0 });
  expect(await invokeAsset("get_asset_stats")).toEqual({ totalAssets: 0 });
  expect(call).toHaveBeenLastCalledWith(
    "tools.query",
    { toolId: "asset-manager", method: "get_asset_stats", args: {} },
    120000
  );
  call.mockResolvedValueOnce({ id: "task" }).mockResolvedValueOnce({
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
  expect(logger.info).toHaveBeenCalledWith(
    "资产导入请求完成",
    expect.objectContaining({
      operationId: "replay-fixture",
      taskId: "task",
      assetId: "asset",
      serializationMs: expect.any(Number),
      totalMs: expect.any(Number),
    })
  );
});
it("keeps byte views and JSON arrays identical for operation replay, including empty files", async () => {
  call.mockImplementation(async (method) =>
    method === "tools.submit"
      ? { id: "task" }
      : {
          snapshot: {
            id: "task",
            status: "completed",
            result: { id: "asset" },
          },
          cursor: {},
        }
  );
  const padded = new Uint8Array(64 * 1024 + 2).fill(128);
  padded[0] = 99;
  padded[padded.length - 1] = 88;
  const view = padded.subarray(1, -1);
  for (const bytes of [view, Array.from(view)])
    await invokeAsset(
      "import_asset_from_bytes",
      { bytes, originalName: "fixture.bin" },
      { operationId: "same" }
    );
  expect(call.mock.calls[0]).toEqual(call.mock.calls[2]);
  expect(call.mock.calls[0][1].args).toEqual({
    originalName: "fixture.bin",
    bytesBase64: btoa(String.fromCharCode(...view)),
  });
  expect(padded.byteLength).toBe(64 * 1024 + 2);
  expect(padded[0]).toBe(99);
  expect(padded[padded.length - 1]).toBe(88);
  await invokeAsset("import_asset_from_bytes", {
    bytes: new Uint8Array(),
    originalName: "empty.bin",
  });
  expect(call).toHaveBeenNthCalledWith(
    5,
    "tools.submit",
    expect.objectContaining({
      args: { bytes: [], originalName: "empty.bin" },
    }),
    120000
  );
});
it("reports a rejected import while preserving its error and progress observer", async () => {
  const onProgress = vi.fn();
  call.mockResolvedValueOnce({ id: "failed-task" }).mockResolvedValueOnce({
    snapshot: {
      id: "failed-task",
      status: "failed",
      error: { code: "ASSET_OPERATION_FAILED", message: "导入失败" },
    },
    cursor: {},
  });
  await expect(
    invokeAsset(
      "import_asset_from_path",
      { originalPath: "fixture.txt" },
      { onProgress }
    )
  ).rejects.toMatchObject({ code: "ASSET_OPERATION_FAILED" });
  expect(onProgress).toHaveBeenCalledOnce();
  expect(logger.warn).toHaveBeenCalledWith(
    "资产导入请求失败",
    expect.objectContaining({
      command: "import_asset_from_path",
      taskId: "failed-task",
      totalMs: expect.any(Number),
    })
  );
});
it("preserves invalid array entries for backend validation instead of coercing them into bytes", async () => {
  const bytes = new Array<number>(64 * 1024).fill(128);
  delete bytes[1];
  const error = new Error("invalid bytes");
  call.mockRejectedValueOnce(error);
  await expect(
    invokeAsset("import_asset_from_bytes", {
      bytes,
      originalName: "invalid.bin",
    })
  ).rejects.toBe(error);
  expect(call.mock.calls[0][1].args.bytes[1]).toBeNull();
  expect(call.mock.calls[0][1].args.bytesBase64).toBeUndefined();
});
