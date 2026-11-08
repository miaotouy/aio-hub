// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  query: vi.fn(),
  waitForTask: vi.fn(),
  cancelAndDrain: vi.fn(),
}));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: mocks,
}));
import { usePluginOcrEngine } from "../platform/plugin-engine";
import type { ImageBlock } from "../types";
const config = {
  pluginId: "ocr",
  contributionId: "primary",
  modelProfile: "mobile",
  language: "en",
};
const block = (): ImageBlock => ({
  id: "one",
  imageId: "image",
  path: "C:/fixture/image.png",
  dataUrl: "data:image/png;base64,AQID",
  canvas: {} as HTMLCanvasElement,
  startY: 0,
  endY: 10,
  width: 10,
  height: 10,
});
const results = [
  { blockId: "one", imageId: "image", text: "recognized", status: "success" },
];
const gate = () => {
  let resolve!: (v: any) => void;
  const promise = new Promise<any>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.submit.mockResolvedValue({ id: "task" });
  mocks.waitForTask.mockResolvedValue({
    id: "task",
    status: "completed",
    result: results,
  });
});
it("checks readiness and sends one backend-owned recognition task with path-based image identity", async () => {
  const engine = usePluginOcrEngine();
  await engine.ensureReady(config);
  expect(mocks.query).toHaveBeenCalledWith("aio-plugin-ocr", "check", config);
  expect(await engine.recognizeBatch([block()], config)).toEqual(results);
  expect(mocks.submit).toHaveBeenCalledWith(
    expect.objectContaining({
      toolId: "aio-plugin-ocr",
      method: "recognize",
      args: {
        ...config,
        images: [
          {
            id: "one",
            groupId: "image",
            path: "C:/fixture/image.png",
            width: 10,
            height: 10,
            metadata: { startY: 0, endY: 10 },
          },
        ],
      },
    })
  );
  expect(mocks.cancelAndDrain).not.toHaveBeenCalled();
});
it("projects current partial results and retains backend failure output", async () => {
  mocks.waitForTask.mockImplementation(async (_id, observer) => {
    observer.onProgress({ progress: { data: results } });
    return {
      status: "failed",
      result: [
        ...results,
        {
          blockId: "two",
          imageId: "image",
          text: "",
          status: "error",
          error: "failed",
        },
      ],
    };
  });
  const progress = vi.fn();
  const output = await usePluginOcrEngine().recognizeBatch(
    [block()],
    config,
    progress
  );
  expect(progress).toHaveBeenCalledWith(results);
  expect(output).toHaveLength(2);
  expect(output[0].text).toBe("recognized");
});
it("waits for a late acceptance receipt and physical cancellation before releasing image inputs", async () => {
  const accepted = gate(),
    drained = gate(),
    started = gate();
  const controller = new AbortController();
  mocks.submit.mockReturnValue(accepted.promise);
  mocks.cancelAndDrain.mockImplementation(() => {
    started.resolve(true);
    return drained.promise;
  });
  mocks.waitForTask.mockResolvedValue({ status: "cancelled" });
  const work = usePluginOcrEngine().recognizeBatch(
    [block()],
    config,
    undefined,
    controller.signal
  );
  let settled = false;
  void work.finally(() => {
    settled = true;
  });
  controller.abort();
  accepted.resolve({ id: "task" });
  await started.promise;
  expect(settled).toBe(false);
  expect(mocks.cancelAndDrain).toHaveBeenCalledOnce();
  drained.resolve({
    status: "cancelled",
    result: [{ ...results[0], status: "cancelled" }],
  });
  expect((await work)[0].status).toBe("cancelled");
});
it("drains the accepted task when its synchronous progress observer throws", async () => {
  const drained = gate(),
    entered = gate();
  mocks.cancelAndDrain.mockImplementation(() => {
    entered.resolve(true);
    return drained.promise;
  });
  mocks.waitForTask.mockImplementation(async (_id, observer) => {
    observer.onProgress({ progress: { data: results } });
  });
  const work = usePluginOcrEngine().recognizeBatch([block()], config, () => {
    throw Error("observer failed");
  });
  const rejected = expect(work).rejects.toThrow("observer failed");
  await entered.promise;
  drained.resolve({ status: "cancelled" });
  await rejected;
});

afterEach(() => {
  vi.useRealTimers();
});
it("retries an uncertain acceptance with the same operation identity before releasing inputs", async () => {
  vi.useFakeTimers();
  mocks.submit
    .mockRejectedValueOnce(new Error("receipt reply lost"))
    .mockResolvedValue({ id: "task" });
  const work = usePluginOcrEngine().recognizeBatch([block()], config);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await work).toEqual(results);
  expect(mocks.submit).toHaveBeenCalledTimes(2);
  expect(mocks.submit.mock.calls[0][0]).toEqual(mocks.submit.mock.calls[1][0]);
});
