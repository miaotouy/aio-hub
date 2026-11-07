// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import type { DetachableComponentRegistration } from "@/types/detachable";
import { markRaw, ref } from "vue";
import { FlaskConical } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "组件测试器",
  path: "/component-tester",
  runMode: "any",
  icon: markRaw(FlaskConical),
  component: () => import("./ComponentTester.vue"),
  description:
    "测试和展示各种 UI 组件、窗口分离同步体系、Element Plus 元素、消息提示和主题色板",
  category: ["开发工具"],
  version: "1.8.0",
};

export const detachableComponents: Record<
  string,
  DetachableComponentRegistration
> = {
  "component-tester:sync-demo": {
    component: () => import("./components/DetachedWindowContent.vue"),
    logicHook: () => ({
      props: ref({
        isDetached: true,
        title: "同步测试组件 (已分离)",
      }),
      listeners: {},
    }),
  },
  // 拖拽配置与高频事件监听测试组件
  "component-tester:drag-drop-playground": {
    component: () => import("./components/DragDropPlayground.vue"),
    logicHook: () => ({
      props: ref({
        isDetached: true,
        title: "拖放测试区 (已分离)",
      }),
      listeners: {},
    }),
  },
  // 布局预览演示组件
  ...["top", "bottom", "left", "right"].reduce(
    (acc, pos) => {
      acc[`component-tester:layout-demo-${pos}`] = {
        component: () => import("./components/DetachedWindowContent.vue"),
        logicHook: () => ({
          props: ref({
            isDetached: true,
            title: `布局预览 (${pos})`,
          }),
          listeners: {},
        }),
      };
      return acc;
    },
    {} as Record<string, DetachableComponentRegistration>
  ),
};

export default {
  id: "component-tester",
  toolConfig,
  detachableComponents,
} satisfies ToolPresentation;
