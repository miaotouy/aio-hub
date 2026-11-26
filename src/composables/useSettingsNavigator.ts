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

import { useRouter, useRoute } from "vue-router";
import { invoke } from "@/platform";
import { createModuleLogger } from "@utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";

import {
  channelLocation,
  isChannelTab,
  type ChannelTab,
} from "@/tools/channel-manager/navigation";

const logger = createModuleLogger("SettingsNavigator");
const errorHandler = createModuleErrorHandler("SettingsNavigator");

/**
 * 设置页面导航 Composable
 * 提供一个统一的方式从任何组件跳转到设置页的特定区域
 * 支持从主窗口和分离窗口中调用
 */
export function useSettingsNavigator() {
  const router = useRouter();
  const route = useRoute();

  /**
   * 检测当前是否在分离窗口中
   */
  const isInDetachedWindow = (): boolean => {
    const path = route.path;
    return (
      path.startsWith("/detached-window/") ||
      path.startsWith("/detached-component/")
    );
  };

  /**
   * 导航到设置页面的指定区域
   * @param sectionId 目标设置区域的 ID (来自 src/config/settings.ts)
   * 可用的 section IDs:
   * - 'general': 通用设置
   * - 'theme-colors': 主题色配置
   * - 'tools': 工具模块
   * - 'about': 关于
   */
  const navigateToSettings = async (sectionId: string) => {
    const location = isChannelTab(sectionId)
      ? channelLocation(sectionId)
      : { path: "/settings", query: { section: sectionId } };
    try {
      if (isInDetachedWindow()) {
        // 在分离窗口中，需要聚焦主窗口并在主窗口中导航
        logger.info("从分离窗口导航到设置页面", { sectionId });

        // 通过 Tauri 命令在主窗口中打开设置页面
        await invoke("navigate_main_window_to_settings", { sectionId });

        logger.info("已请求主窗口导航到设置页面", { sectionId });
      } else {
        // 在主窗口中，直接使用路由导航
        logger.info("在主窗口中导航到设置页面", { sectionId });
        await router.push(location);
      }
    } catch (error) {
      errorHandler.error(error, "导航到设置页面失败", {
        context: { sectionId },
      });
      // 降级处理：尝试直接使用路由导航
      await router.push(location);
    }
  };

  const navigateToChannels = (tab: ChannelTab) => navigateToSettings(tab);
  return { navigateToSettings, navigateToChannels };
}
