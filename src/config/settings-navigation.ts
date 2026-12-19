// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ManualGuide } from "../shared/manual/types";
import type { LocationQueryRaw } from "vue-router";

export interface SettingsPage {
  manual?: ManualGuide;
  id: string;
  title: string;
  description: string;
  groupId: string;
  moduleIds: string[];
  layout?: "workspace";
}

export interface SettingsGroup {
  id: string;
  title: string;
  pageIds: string[];
}

export const settingsGroups: SettingsGroup[] = [
  { id: "general", title: "通用", pageIds: ["general", "storage"] },
  { id: "appearance", title: "外观", pageIds: ["appearance", "css-override"] },
  {
    id: "tools-environment",
    title: "工具与环境",
    pageIds: ["tools", "environment"],
  },
  {
    id: "advanced",
    title: "高级与维护",
    pageIds: ["log-settings", "about"],
  },
];

export const settingsPages: SettingsPage[] = [
  {
    id: "general",
    title: "常用设置",
    description: "配置应用行为、窗口、网络、下载、启动项和语言。",
    groupId: "general",
    moduleIds: ["general", "startup", "language"],
    manual: { documents: ["user-guide/settings/general-startup.md"] },
  },
  {
    id: "storage",
    title: "数据与存储",
    description: "管理应用资产和工具文件的存储位置。",
    groupId: "general",
    moduleIds: ["asset-management"],
    manual: { documents: ["user-guide/settings/logs-assets.md"] },
  },
  {
    id: "appearance",
    title: "主题与界面",
    description: "调整主题色、壁纸、透明度、模糊和窗口效果。",
    groupId: "appearance",
    moduleIds: ["theme-colors", "theme-appearance"],
    manual: { documents: ["user-guide/settings/appearance.md"] },
  },
  {
    id: "css-override",
    title: "样式覆盖",
    description: "使用 CSS 预设或自定义样式调整应用界面。",
    groupId: "appearance",
    moduleIds: ["css-override"],
    layout: "workspace",
    manual: { documents: ["user-guide/settings/custom-css.md"] },
  },
  {
    id: "tools",
    title: "工具模块",
    description: "管理工具显示状态和工作区中的工具入口。",
    groupId: "tools-environment",
    moduleIds: ["tools"],
    manual: { documents: ["user-guide/settings/tool-management.md"] },
  },
  {
    id: "environment",
    title: "运行环境",
    description:
      "在这里设置智能体共用的 Shell、工作目录和 PATH，以及技能脚本引擎和外部依赖。",
    groupId: "tools-environment",
    moduleIds: ["process-environment", "environment"],
  },
  {
    id: "log-settings",
    title: "日志与诊断",
    description: "本机调试接管、现场记录与日志输出。",
    groupId: "advanced",
    moduleIds: ["log-settings"],
    manual: { documents: ["user-guide/settings/logs-assets.md"] },
  },
  {
    id: "about",
    title: "关于与更新",
    description: "查看版本信息、更新状态和项目相关信息。",
    groupId: "advanced",
    moduleIds: ["about"],
    manual: { documents: ["user-guide/settings/about.md"] },
  },
];

const settingsPageIds = new Set(settingsPages.map((page) => page.id));

const settingsPageById = new Map(settingsPages.map((page) => [page.id, page]));

const settingsModuleToPage = new Map(
  settingsPages.flatMap((page) =>
    page.moduleIds.map((moduleId) => [moduleId, page.id] as const)
  )
);

export function resolveSettingsPageId(sectionId?: string): string {
  if (sectionId && settingsPageIds.has(sectionId)) {
    return sectionId;
  }

  return settingsModuleToPage.get(sectionId || "") || settingsPages[0].id;
}

export function getSettingsPage(pageId: string): SettingsPage {
  return (
    settingsPageById.get(resolveSettingsPageId(pageId)) || settingsPages[0]
  );
}

export function settingsLocation(pageId: string, query: LocationQueryRaw = {}) {
  return {
    path: "/settings",
    query: { ...query, section: resolveSettingsPageId(pageId) },
  };
}
