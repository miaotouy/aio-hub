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

import { defineStore } from "pinia";
import { ref, computed } from "vue";
import { debounce } from "lodash-es";
import { setAppTimezoneProvider } from "@/utils/appTimezone";
import { customMessage } from "@/utils/customMessage";
import { avoidSemanticColorHueCollisions } from "@/utils/themeColors";
import {
  appSettingsManager,
  defaultAppSettings,
  defaultAppearanceSettings,
  defaultEnvironmentSettings,
  type AppSettings,
} from "@/utils/appSettings";

/**
 * 全局应用设置 Store
 * 提供响应式的设置状态和持久化操作
 */
export const useAppSettingsStore = defineStore("appSettings", () => {
  const settings = ref<AppSettings>({ ...defaultAppSettings });
  const isLoaded = ref(false);
  let loading: Promise<AppSettings> | undefined;
  let damagedSettings = false;
  const settingsError =
    "应用设置文件已损坏，修改暂时无法保存。请修复 app-settings/settings.json 后重新加载，或在设置中恢复默认值。";
  let writes = Promise.resolve();

  function enqueueSave(save: () => Promise<void>): Promise<void> {
    const write = writes.then(save);
    writes = write.catch(() => {});
    return write;
  }

  // 防抖保存（300ms），避免频繁写入磁盘
  const _debouncedSave = debounce(() => {
    void enqueueSave(() => appSettingsManager.save(settings.value)).catch(
      () => {}
    );
  }, 300);

  /**
   * 初始化时调用一次，从磁盘加载设置
   */
  function load(): Promise<AppSettings> {
    // Theme and root initialization can request the same first-time file together.
    loading ??= appSettingsManager
      .load({ throwOnError: true })
      .then((loaded) => {
        damagedSettings = false;
        settings.value = loaded;
        isLoaded.value = true;
        return loaded;
      })
      .catch((error: unknown) => {
        if (!(error instanceof SyntaxError)) throw error;
        // Keep the window usable without letting a theme change overwrite storage paths.
        damagedSettings = true;
        _debouncedSave.cancel();
        isLoaded.value = true;
        customMessage.error(settingsError);
        return settings.value;
      })
      .finally(() => {
        loading = undefined;
      });
    return loading;
  }

  /**
   * 更新部分设置，自动触发防抖保存
   * @param updates 要更新的设置项
   */
  function update(updates: Partial<AppSettings>): void {
    settings.value = { ...settings.value, ...updates };
    if (!damagedSettings) _debouncedSave();
  }

  /**
   * 立即保存当前设置，用于变更后马上需要后端读取 settings.json 的场景
   */
  async function saveNow(updates?: Partial<AppSettings>): Promise<void> {
    if (damagedSettings) throw new Error(settingsError);
    _debouncedSave.cancel();
    await enqueueSave(async () => {
      await appSettingsManager.save({ ...settings.value, ...updates });
      if (updates) settings.value = { ...settings.value, ...updates };
    });
  }

  /** 仅主窗口在加载设置后迁移。写入失败时保留旧记录供下次启动重试。 */
  async function migrateHomeTiles(): Promise<void> {
    if (settings.value.homeTiles !== undefined) return;
    const key = "app-pinned-quick-access";
    const saved = localStorage.getItem(key);
    if (saved === null) return;
    const paths: unknown = JSON.parse(saved);
    if (!Array.isArray(paths)) return;
    const unique = new Set(
      paths.filter(
        (path): path is string =>
          typeof path === "string" && path.startsWith("/") && path.length > 1
      )
    );
    await saveNow({ homeTiles: [...unique].map((path) => ({ path })) });
    localStorage.removeItem(key);
  }

  /**
   * 重置所有设置为默认值
   */
  async function reset(): Promise<AppSettings> {
    _debouncedSave.cancel();
    await enqueueSave(async () => {
      await appSettingsManager.save(defaultAppSettings);
      damagedSettings = false;
      settings.value = { ...defaultAppSettings };
    });
    return defaultAppSettings;
  }

  // --- 常用 Computed Getters ---
  // 避免组件中出现 store.settings.appearance?.xxx 这种繁琐且可能 undefined 的访问

  /** 外观设置 */
  const appearance = computed(
    () => settings.value.appearance ?? defaultAppearanceSettings
  );

  /** 运行环境与外部依赖设置 */
  const environment = computed(
    () => settings.value.environment ?? defaultEnvironmentSettings
  );

  /** 主题模式 */
  const theme = computed(() => settings.value.theme ?? "auto");

  /** 工具可见性 */
  const toolsVisible = computed(() => settings.value.toolsVisible ?? {});

  /** 工具排序 */
  const toolsOrder = computed(() => settings.value.toolsOrder ?? []);

  /** 侧边栏模式 */
  const sidebarMode = computed(() => settings.value.sidebarMode ?? "sidebar");

  /** 首页分类栏布局位置 */
  const homeCategoryLayout = computed(
    () => settings.value.homeCategoryLayout ?? "left"
  );

  /** 首页工具卡片呈现风格 */
  const homeCardStyle = computed(
    () => settings.value.homeCardStyle ?? "classic"
  );
  /** 是否显示首页 Doodle 容器 */
  const showHomeDoodle = computed(() => settings.value.showHomeDoodle ?? true);

  /** 是否启用花哨样式的 Doodle 标题 */
  const enableFancyDoodle = computed(
    () => settings.value.enableFancyDoodle ?? false
  );
  /**
   * 生效的主题色。
   *
   * 自动提取色会按当前的成功、警告、危险和信息语义色重新避碰，因此用户
   * 修改任一语义色后无需重新提取壁纸，已应用的主题色也不会产生色相冲突。
   */
  const effectiveThemeColor = computed(() => {
    const app = appearance.value;
    const isExtracted = !!(
      app.autoExtractThemeColorFromWallpaper && app.wallpaperExtractedThemeColor
    );
    if (!isExtracted) return settings.value.themeColor ?? "#409eff";

    return avoidSemanticColorHueCollisions(app.wallpaperExtractedThemeColor!, {
      success: settings.value.successColor,
      warning: settings.value.warningColor,
      danger: settings.value.dangerColor,
      info: settings.value.infoColor,
    });
  });

  return {
    settings,
    isLoaded,
    load,
    update,
    saveNow,
    migrateHomeTiles,
    reset,
    appearance,
    environment,
    theme,
    toolsVisible,
    toolsOrder,
    sidebarMode,
    homeCategoryLayout,
    homeCardStyle,
    showHomeDoodle,
    enableFancyDoodle,
    effectiveThemeColor,
  };
});

// 由时区工具按需读取，避免 time.ts 静态依赖本 Store 造成模块循环。
setAppTimezoneProvider(() => {
  const timezone = useAppSettingsStore().settings.timezone;
  return timezone && timezone !== "auto" ? timezone : undefined;
});
