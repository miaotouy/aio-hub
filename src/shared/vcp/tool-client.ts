// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { VcpToolCommand, VcpToolRpc } from "./tools";
import type {
  createBackendToolsClient,
  ToolTaskObserver,
} from "../runtime/tool-client";
import { abortable } from "../runtime/abort";
export function createVcpToolClient(
  transport: {
    call(
      method: "vcpTools.submit",
      payload: VcpToolCommand
    ): Promise<VcpToolRpc["vcpTools.submit"]["result"]>;
  },
  tools: Pick<
    ReturnType<typeof createBackendToolsClient>,
    "waitForTask" | "cancel"
  >,
  cleanupError: (error: unknown) => void = () => {}
) {
  return {
    async execute(command: VcpToolCommand, observer?: ToolTaskObserver) {
      const signal = observer?.signal;
      signal?.throwIfAborted();
      const acceptance = transport.call("vcpTools.submit", command);
      let receipt;
      try {
        receipt = await abortable(acceptance, signal);
      } catch (error) {
        if (signal?.aborted)
          void acceptance
            .then((task) => tools.cancel(task.id))
            .catch(cleanupError);
        throw error;
      }
      try {
        signal?.throwIfAborted();
        const task = await abortable(
          tools.waitForTask(receipt.id, observer),
          signal
        );
        if (task.status !== "completed")
          throw Object.assign(
            Error(task.error?.message ?? "分布式工具执行已结束"),
            { code: task.error?.code, taskId: task.id }
          );
        signal?.throwIfAborted();
        return task.result;
      } catch (error) {
        // Explicit connection/request cancellation releases the task; page refresh alone leaves it running.
        void tools.cancel(receipt.id).catch(cleanupError);
        throw error;
      }
    },
  };
}
