// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { Blob as NodeBlob } from "node:buffer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installPreviewDownloads } from "./preview-download-host.js";

let frame: HTMLIFrameElement;
let dispose: () => void;
const createUrl = vi.fn(() => "blob:test-download");
const revoke = vi.fn();
function request(name: string, blob: NodeBlob, source = frame.contentWindow) {
  window.dispatchEvent(
    new MessageEvent("message", {
      source,
      data: { type: "preview-download", name, blob },
    })
  );
}
beforeEach(() => {
  frame = document.createElement("iframe");
  document.body.append(frame);
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal(
    "URL",
    Object.assign(class {}, {
      createObjectURL: createUrl,
      revokeObjectURL: revoke,
    })
  );
  dispose = installPreviewDownloads(frame);
});
afterEach(() => {
  dispose();
  frame.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it("offers one confirmed local file and releases it when dismissed", async () => {
  const file = new NodeBlob(['{"result":true}'], { type: "application/json" });
  request("other.json", file, window);
  request("result.json", file);
  request("repeat.json", file);
  await vi.waitFor(() =>
    expect(frame.nextElementSibling?.querySelector("a")?.download).toBe(
      "result.json"
    )
  );
  const link = frame.nextElementSibling!.querySelector("a")!;
  expect(
    link.dispatchEvent(new MouseEvent("click", { cancelable: true }))
  ).toBe(false);
  expect(createUrl).toHaveBeenCalledTimes(1);
  frame.nextElementSibling!.querySelector("button")!.click();
  expect(revoke).toHaveBeenCalledWith("blob:test-download");
  expect(frame.nextElementSibling).toBeNull();
});
it.each([
  ["file.exe", "hello", "text/plain"],
  ["wrong.png", "some text", "image/png"],
  ["bad.json", "{", "application/json"],
  ["../result.txt", "hi", "text/plain"],
  ["large.txt", new Uint8Array(16 * 1024 * 1024 + 1), "text/plain"],
] as const)("withholds the save action for %s", async (name, bytes, type) => {
  request(name, new NodeBlob([bytes], { type }));
  await vi.waitFor(() =>
    expect(frame.nextElementSibling?.querySelector("button")).toBeTruthy()
  );
  expect(frame.nextElementSibling!.querySelector("a")).toBeNull();
  expect(createUrl).not.toHaveBeenCalled();
});
