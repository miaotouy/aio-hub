// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect, vi } from "vitest";
import { createFileTransferClient } from "@/shared/file-operator/transfer-client";
import type { FileTransferRpc } from "@/shared/file-operator/transfers";
it("cancels a stalled chunk transport promptly and asks the backend to close its accepted task", async () => {
  const signal = new AbortController();
  let started!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  const close = vi.fn();
  const client = createFileTransferClient(
    {
      call: async <M extends keyof FileTransferRpc>(
        method: M
      ): Promise<FileTransferRpc[M]["result"]> => {
        if (method === "fileOperator.prepareTransfer")
          return { id: "owned-transfer" } as FileTransferRpc[M]["result"];
        if (method === "fileOperator.closeTransfer") {
          close();
          return null as FileTransferRpc[M]["result"];
        }
        started();
        return new Promise(() => {});
      },
    },
    {
      waitForTask: (_taskId, observer) =>
        new Promise((_resolve, reject) =>
          observer!.signal!.addEventListener(
            "abort",
            () => reject(observer!.signal!.reason),
            { once: true }
          )
        ),
    }
  );
  const result = client.read(
    {
      operationId: "request",
      path: "C:/notes.bin",
      source: { type: "vcp", serverId: "local", requestId: "external" },
    },
    { signal: signal.signal }
  );
  await reading;
  signal.abort(Error("连接已断开"));
  await expect(result).rejects.toThrow("连接已断开");
  expect(close).toHaveBeenCalledOnce();
});
