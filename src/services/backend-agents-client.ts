// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createAgentRepositoryClient } from "@/shared/runtime/agents";
import { backgroundJsRuntimeBridge } from "@/services/background-js-runtime-bridge";
import { useNotificationStore } from "@/stores/notification";

const client = createAgentRepositoryClient({
  call: (method, payload) => backgroundJsRuntimeBridge.call(method, payload),
});

export const backendAgentsClient = {
  ...client,
  async list() {
    const snapshot = await client.list();
    const cleanup = snapshot.retiredBindingsCleanup;
    if (cleanup) {
      useNotificationStore().push({
        title: "已清理退役工具绑定",
        content: `已从 ${cleanup.agentCount} 个智能体中移除以下工具的旧绑定：${cleanup.toolNames.join("、")}。`,
        type: "system",
        source: "智能体管理",
      });
    }
    return snapshot;
  },
};
