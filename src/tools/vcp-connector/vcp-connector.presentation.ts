// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./vcp-connector.definition";
import type { ToolConfig } from "@/presentation/tools";
import type { DetachableComponentRegistration } from "@/types/detachable";
import { markRaw, ref } from "vue";
import VcpConnectorIcon from "@/components/icons/VcpConnectorIcon.vue";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(VcpConnectorIcon),
  component: () => import("./VcpConnector.vue"),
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
  id: definition.id,
  toolConfig,
  detachableComponents,
  agentConfigSections: [
    {
      id: "vcp-connector:memory",
      moduleId: "vcp-connector",
      title: "VCP 记忆与环境",
      keywords: "VCP 日记 知识库 RAG 记忆 召回 桥接 环境 宏 模板",
      targetSectionId: "memory.recall",
      component: () => import("./components/agent/VcpMemorySection.vue"),
    },
  ],
} satisfies ToolPresentation;
