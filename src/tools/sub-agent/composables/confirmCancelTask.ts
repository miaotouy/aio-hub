// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ElMessageBox } from "element-plus";
import type { BackgroundTaskSnapshot } from "@/services/background-tasks/types";
import { createModuleLogger } from "@/utils/logger";
import { customMessage } from "@/utils/customMessage";
import { cancelBackgroundTask } from "./useBackgroundTaskSync";
/** 用户确认后向共享后台发送取消命令。 */
export async function confirmCancelTask(
  task: BackgroundTaskSnapshot,
  agentName: string
): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定要取消「${agentName}」的后台任务吗？取消后子会话的生成会被立即中止。`,
      "取消后台任务",
      {
        type: "warning",
        confirmButtonText: "取消任务",
        cancelButtonText: "保留任务",
        lockScroll: false,
      }
    );
  } catch {
    // 用户放弃取消
    return;
  }

  try {
    const cancelled = await cancelBackgroundTask(task.taskId);
    if (cancelled) customMessage.success("已取消后台任务");
    else customMessage.warning("任务已结束，无需取消");
  } catch (error) {
    createModuleLogger("sub-agent").warn("取消后台任务失败", {
      taskId: task.taskId,
      error,
    });
    customMessage.error(
      error instanceof Error ? error.message : "取消失败，请稍后重试"
    );
  }
}
