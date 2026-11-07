// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import type { DetachableComponentRegistration } from "@/types/detachable";
import { markRaw, ref } from "vue";
import VcpConnectorIcon from "@/components/icons/VcpConnectorIcon.vue";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "VCP 连接器",
  path: "/vcp-connector",
  runMode: "main-only",
  icon: markRaw(VcpConnectorIcon),
  component: () => import("./VcpConnector.vue"),
  description:
    "VCP 分布式连接中心 - 支持跨节点工具共享、RAG 监控及 Agent 消息广播",
  category: ["开发工具", "VCP", "AI 工具"],
  version: "2.2.0",
};

export const detachableComponents: Record<
  string,
  DetachableComponentRegistration
> = {
  "vcp-connector:monitor": {
    component: () => import("./components/monitor/MessageMonitorPage.vue"),
    logicHook: () => ({
      // 显式注入 isDetached 状态，告知组件它正处于分离模式
      props: ref({
        isDetached: true,
      }),
      listeners: {},
    }),
  },
};

export default {
  id: "vcp-connector",
  toolConfig,
  detachableComponents,
} satisfies ToolPresentation;
