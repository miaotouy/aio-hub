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

/**
 * SmartOCR 配置管理
 * 使用 Tauri 文件系统存储配置
 * 为每种引擎类型分别存储配置，切换引擎时不会丢失其他引擎的配置
 */

import { createConfigManager } from "@/utils/configManager";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { migratePluginOcrEngineConfig } from "../platform/config-migration";
import type {
  OcrEngineConfig,
  OcrEngineType,
  SmartOcrConfig,
  EngineConfigs,
} from "../../../shared/ocr/types";

import { defaultSmartOcrConfig } from "../../../shared/ocr/config";
export { defaultSmartOcrConfig, getCurrentEngineConfig } from "../../../shared/ocr/config";

// 创建模块错误处理器
const errorHandler = createModuleErrorHandler("smart-ocr/config");

export type { SmartOcrConfig } from "../../../shared/ocr/types";

// 创建配置管理器实例
const smartOcrConfigManager = createConfigManager<SmartOcrConfig>({
  moduleName: "smart-ocr",
  fileName: "config.json",
  version: "2.0.0",
  debounceDelay: 200,
  createDefault: () => defaultSmartOcrConfig,
  mergeConfig: (defaultConfig, loadedConfig) => {
    // 合并当前引擎类型
    const currentEngineType =
      loadedConfig.currentEngineType || defaultConfig.currentEngineType;

    // 合并各个引擎的配置
    const mergedEngineConfigs: EngineConfigs = {
      tesseract: {
        ...defaultConfig.engineConfigs.tesseract,
        ...(loadedConfig.engineConfigs?.tesseract || {}),
      },
      native: {
        ...defaultConfig.engineConfigs.native,
        ...(loadedConfig.engineConfigs?.native || {}),
      },
      vlm: {
        ...defaultConfig.engineConfigs.vlm,
        ...(loadedConfig.engineConfigs?.vlm || {}),
      },
      cloud: {
        ...defaultConfig.engineConfigs.cloud,
        ...(loadedConfig.engineConfigs?.cloud || {}),
      },
      plugin: migratePluginOcrEngineConfig(loadedConfig.engineConfigs?.plugin),
    };

    // 合并切图配置
    const mergedSlicerConfig = {
      ...defaultConfig.slicerConfig,
      ...loadedConfig.slicerConfig,
    };

    return {
      currentEngineType,
      engineConfigs: mergedEngineConfigs,
      slicerConfig: mergedSlicerConfig,
      version: "2.0.0",
    };
  },
});

/**
 * 加载配置
 */
export const loadSmartOcrConfig = async (): Promise<SmartOcrConfig> => {
  try {
    return await smartOcrConfigManager.load();
  } catch (error) {
    errorHandler.handle(error as Error, {
      userMessage: "加载 SmartOCR 配置失败",
      showToUser: false,
    });
    return defaultSmartOcrConfig;
  }
};

/**
 * 保存配置
 */
export const saveSmartOcrConfig = async (
  config: SmartOcrConfig
): Promise<void> => {
  try {
    await smartOcrConfigManager.save(config);
  } catch (error) {
    errorHandler.handle(error as Error, {
      userMessage: "保存 SmartOCR 配置失败",
      showToUser: false,
    });
    throw error;
  }
};

/**
 * 更新部分配置
 */
export const updateSmartOcrConfig = async (
  updates: Partial<SmartOcrConfig>
): Promise<SmartOcrConfig> => {
  try {
    return await smartOcrConfigManager.update(updates);
  } catch (error) {
    errorHandler.handle(error as Error, {
      userMessage: "更新 SmartOCR 配置失败",
      showToUser: false,
    });
    throw error;
  }
};

/**
 * 防抖保存函数
 */
export const debouncedSaveConfig = smartOcrConfigManager.saveDebounced;

/**
 * 根据当前引擎类型获取对应的引擎配置
 */

/**
 * 更新特定引擎的配置
 */
export const updateEngineConfig = (
  config: SmartOcrConfig,
  engineType: OcrEngineType,
  engineConfig: Partial<OcrEngineConfig>
): SmartOcrConfig => {
  const newEngineConfigs = { ...config.engineConfigs };

  switch (engineType) {
    case "tesseract":
      newEngineConfigs.tesseract = {
        ...newEngineConfigs.tesseract,
        ...(engineConfig as Partial<typeof newEngineConfigs.tesseract>),
      };
      break;
    case "native":
      newEngineConfigs.native = {
        ...newEngineConfigs.native,
        ...(engineConfig as Partial<typeof newEngineConfigs.native>),
      };
      break;
    case "vlm":
      newEngineConfigs.vlm = {
        ...newEngineConfigs.vlm,
        ...(engineConfig as Partial<typeof newEngineConfigs.vlm>),
      };
      break;
    case "cloud":
      newEngineConfigs.cloud = {
        ...newEngineConfigs.cloud,
        ...(engineConfig as Partial<typeof newEngineConfigs.cloud>),
      };
      break;
    case "plugin":
      newEngineConfigs.plugin = {
        ...newEngineConfigs.plugin,
        ...(engineConfig as Partial<typeof newEngineConfigs.plugin>),
      };
      break;
  }

  return {
    ...config,
    engineConfigs: newEngineConfigs,
  };
};
