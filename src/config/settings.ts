// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
import { defineAsyncComponent, type Component } from "vue";
export {
  settingsGroups,
  settingsPages,
  resolveSettingsPageId,
  getSettingsPage,
  settingsLocation,
} from "./settings-navigation";
export type { SettingsPage, SettingsGroup } from "./settings-navigation";

export interface SettingsModule {
  id: string;
  title: string;
  component?: Component;
}

export const settingsModules: SettingsModule[] = [
  {
    id: "general",
    title: "通用设置",
    component: defineAsyncComponent(
      () => import("../views/Settings/general/GeneralSettings.vue")
    ),
  },
  {
    id: "theme-colors",
    title: "主题色配置",
    component: defineAsyncComponent(
      () => import("../views/Settings/general/ThemeColorSettings.vue")
    ),
  },
  {
    id: "theme-appearance",
    title: "主题壁纸外观",
    component: defineAsyncComponent(
      () => import("../views/Settings/general/ThemeAppearanceSettings.vue")
    ),
  },
  {
    id: "css-override",
    title: "CSS 样式覆盖",
    component: defineAsyncComponent(
      () => import("../views/Settings/css/CssOverrideSettings.vue")
    ),
  },
  {
    id: "asset-management",
    title: "存储目录",
    component: defineAsyncComponent(
      () => import("../views/Settings/general/AssetSettings.vue")
    ),
  },
  {
    id: "startup",
    title: "启动项管理",
    component: defineAsyncComponent(
      () => import("../views/Settings/general/StartupSettings.vue")
    ),
  },
  {
    id: "process-environment",
    title: "进程与脚本",
    component: defineAsyncComponent(
      () =>
        import("../views/Settings/environment/ProcessEnvironmentSettings.vue")
    ),
  },
  {
    id: "environment",
    title: "外部依赖",
    component: defineAsyncComponent(
      () => import("../views/Settings/environment/EnvironmentSettings.vue")
    ),
  },
  {
    id: "tools",
    title: "工具模块",
    component: defineAsyncComponent(
      () => import("../views/Settings/general/ToolsSettings.vue")
    ),
  },
  {
    id: "log-settings",
    title: "日志与诊断",
    component: defineAsyncComponent(
      () => import("../views/Settings/general/LogSettings.vue")
    ),
  },
  {
    id: "language",
    title: "语言设置",
    component: defineAsyncComponent(
      () => import("../views/Settings/general/LanguageSettings.vue")
    ),
  },
  {
    id: "about",
    title: "关于",
    component: defineAsyncComponent(
      () => import("../views/Settings/about/AboutSettings.vue")
    ),
  },
];

export function getSettingsModule(
  moduleId: string
): SettingsModule | undefined {
  return settingsModules.find((module) => module.id === moduleId);
}
