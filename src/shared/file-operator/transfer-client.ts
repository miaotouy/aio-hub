// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  createBackendToolsClient,
  ToolTaskObserver,
} from "../runtime/tool-client";
import type { ToolTaskSnapshot } from "../runtime/tools";
import type {
  FileTransferRpc,
  FileTransferCommand,
  ExternalFileTransferResult,
} from "./transfers";
function pause(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(finish, 40);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
export function createFileTransferClient(
  transport: {
    call<M extends keyof FileTransferRpc>(
      method: M,
      payload: FileTransferRpc[M]["params"]
    ): Promise<FileTransferRpc[M]["result"]>;
  },
  tools: Pick<ReturnType<typeof createBackendToolsClient>, "waitForTask">,
  onCleanupError: (error: unknown) => void = () => {}
) {
  return {
    async read(
      command: FileTransferCommand,
      observer?: Pick<ToolTaskObserver, "signal" | "onApproval">
    ): Promise<ExternalFileTransferResult> {
      const lifetime = new AbortController();
      const timer = setTimeout(
        () => lifetime.abort(Error("外部文件传输等待超时，请重新发起")),
        115000
      );
      const signal = observer?.signal
        ? AbortSignal.any([observer.signal, lifetime.signal])
        : lifetime.signal;
      let task: ToolTaskSnapshot | undefined;
      let terminal: ToolTaskSnapshot | undefined, failure: unknown;
      try {
        signal.throwIfAborted();
        task = await abortable(
          transport.call("fileOperator.prepareTransfer", command),
          signal
        );
        const done = tools
          .waitForTask(task.id, { signal, onApproval: observer?.onApproval })
          .then(
            (value) => {
              terminal = value;
              return value;
            },
            (error) => {
              failure = error;
              throw error;
            }
          );
        void done.catch(() => {});
        const chunks: string[] = [];
        let offset = 0;
        for (;;) {
          signal.throwIfAborted();
          if (failure) throw failure;
          if (terminal && terminal.status !== "completed")
            throw Object.assign(
              Error(terminal.error?.message ?? "文件外传已停止"),
              { code: terminal.error?.code }
            );
          const chunk = await abortable(
            transport.call("fileOperator.readTransferChunk", {
              taskId: task.id,
              offset,
            }),
            signal
          );
          if (chunk.status === "pending") {
            await pause(signal);
            continue;
          }
          if (
            chunk.offset !== offset ||
            chunk.nextOffset < offset ||
            (!chunk.eof && chunk.nextOffset === offset)
          )
            throw Error("文件分块顺序异常，请重新发起传输");
          chunks.push(chunk.data);
          offset = chunk.nextOffset;
          if (chunk.eof) {
            const result = await done;
            if (result.status !== "completed")
              throw Object.assign(
                Error(result.error?.message ?? "文件外传未完成"),
                { code: result.error?.code }
              );
            signal.throwIfAborted();
            return {
              normalizedPath: chunk.normalizedPath,
              size: chunk.size,
              mimeType: chunk.mimeType,
              fileData: chunks.join(""),
            };
          }
        }
      } finally {
        clearTimeout(timer);
        lifetime.abort();
        if (task) {
          const cleanup = new AbortController();
          const deadline = setTimeout(
            () => cleanup.abort(Error("文件外传清理请求超时")),
            2000
          );
          try {
            await abortable(
              transport.call("fileOperator.closeTransfer", { taskId: task.id }),
              cleanup.signal
            );
          } catch (error) {
            onCleanupError(error);
          } finally {
            clearTimeout(deadline);
          }
        }
      }
    },
  };
}
