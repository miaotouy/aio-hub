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
        title:
          cleanup.agents.length === 1
            ? `「${cleanup.agents[0].name}」智能体配置已迁移`
            : `${cleanup.agents.length} 个智能体配置已迁移`,
        content: cleanup.agents
          .map(({ name, changes }) => `「${name}」${changes.join("；")}。`)
          .join("\n"),
        type: "system",
        source: "智能体管理",
      });
    }
    return snapshot;
  },
};
