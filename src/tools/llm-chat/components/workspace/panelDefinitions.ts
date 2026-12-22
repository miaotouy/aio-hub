// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent, markRaw } from "vue";
import {
  SlidersHorizontal,
  MessagesSquare,
  Activity,
  FolderOpen,
} from "lucide-vue-next";
import type { ChatPanelType } from "../../types/workspace";

export const chatPanelDefinitions = {
  parameters: {
    title: "Agent 参数",
    description: "调整当前 Agent 的模型、预设与生成参数",
    icon: markRaw(SlidersHorizontal),
    component: defineAsyncComponent(
      () => import("../sidebar/ParametersSidebar.vue")
    ),
    instanceKey: () => "parameters",
  },
  companion: {
    title: "子会话",
    description: "查看当前会话派发的任务与执行消息",
    icon: markRaw(MessagesSquare),
    component: defineAsyncComponent(
      () => import("@/tools/sub-agent/components/CompanionSessionPanel.vue")
    ),
    instanceKey: (childSessionId: string) => `companion:${childSessionId}`,
  },
  tasks: {
    title: "后台任务",
    description: "查看后台任务与子会话执行状态，定位任务详情",
    icon: markRaw(Activity),
    component: defineAsyncComponent(
      () => import("./BackgroundTaskPanePanel.vue")
    ),
    instanceKey: () => "tasks",
  },
  workspace: {
    title: "工作区",
    description: "浏览当前会话和全局工作区的文件，预览文档与媒体",
    icon: markRaw(FolderOpen),
    component: defineAsyncComponent(
      () => import("./WorkspaceFoldersPanel.vue")
    ),
    instanceKey: () => "workspace",
  },
} satisfies Record<ChatPanelType, unknown>;
