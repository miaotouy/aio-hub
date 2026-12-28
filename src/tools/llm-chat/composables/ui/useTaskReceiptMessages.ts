// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, shallowRef, watch } from "vue";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { subAgentTasks } from "@/services/backend-sub-agents-client";
import {
  dispatchLinks,
  resolveDispatch,
  type TaskLink,
} from "@/tools/sub-agent/components/taskDispatch";

/** 只合并当前路径上已有终态卡片的投递；保留原消息树供上下文、分支与导出使用。 */
export function useTaskReceiptMessages(source: () => ChatMessageNode[]) {
  const candidates = computed(() => {
    const links = new Map<string, TaskLink>();
    const receipts = new Map<string, TaskLink>();
    for (const message of source()) {
      if (message.role === "tool") {
        for (const [id, link] of dispatchLinks(message)) links.set(id, link);
      } else if (message.role === "system") {
        const origin = message.metadata?.origin;
        if (
          origin?.kind !== "system" ||
          origin.channel !== "system_event" ||
          !origin.taskId
        )
          continue;
        const link = links.get(origin.taskId);
        if (link) receipts.set(message.id, link);
      }
    }
    return receipts;
  });
  const hidden = shallowRef(new Set<string>());
  watch(
    candidates,
    (receipts, _, onCleanup) => {
      // 后台回执内嵌的是受理时的状态，终态可能晚于父消息到达当前窗口。
      function refresh() {
        const next = new Set<string>();
        for (const [id, link] of receipts) {
          const task = resolveDispatch(
            link,
            subAgentTasks.getSnapshot(link.taskId)
          );
          if (
            task &&
            ["completed", "failed", "cancelled", "interrupted"].includes(
              task.state
            )
          )
            next.add(id);
        }
        if (
          next.size !== hidden.value.size ||
          [...next].some((id) => !hidden.value.has(id))
        )
          hidden.value = next;
      }
      refresh();
      if (receipts.size) onCleanup(subAgentTasks.subscribe(refresh));
    },
    { immediate: true }
  );
  return computed(() =>
    hidden.value.size
      ? source().filter((node) => !hidden.value.has(node.id))
      : source()
  );
}
