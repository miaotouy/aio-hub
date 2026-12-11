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
 * 模型元数据管理 Composable
 *
 * 这是一个通用的模型元数据管理系统，支持为模型预设任意属性。
 * 同时保持向后兼容原有的 useModelIcons API。
 */

import { computed } from "vue";
import type {
  ModelMetadataRule,
  ModelMetadataProperties,
} from "../types/model-metadata";
import type { LlmModelInfo } from "../types/llm-profiles";
import {
  getBundledModelIconPath,
  getMatchedModelProperties,
  getMatchedRuleChain,
  isValidIconPath,
} from "../config/model-metadata";
import { convertFileSrc } from "@/platform/native/core";
import { useModelMetadataStore } from "../stores/modelMetadataStore";
import { materializeModelMetadata } from "@/utils/modelMetadataMaterialization";
import { resolveAppliedModelGroup } from "@/utils/modelMetadataApplication";

/**
 * 模型元数据配置管理 (Composable 封装)
 * 现已重构为 useModelMetadataStore 的薄包装
 */
export function useModelMetadata() {
  const store = useModelMetadataStore();

  /** Resolve active rules once and materialize their values into a persisted model snapshot. */
  function materializeModel(
    model: LlmModelInfo,
    options?: Parameters<typeof materializeModelMetadata>[2]
  ) {
    const chain = getMatchedRuleChain(store.rules, model.id, model.provider);
    const properties = getMatchedModelProperties(
      store.rules,
      model.id,
      model.provider
    );
    const sourceGroupIsTransportProvider =
      Boolean(model.group && model.provider) &&
      model.group!.toLocaleLowerCase() === model.provider!.toLocaleLowerCase();
    const shouldApplyMetadataGroup =
      !options?.fillOnly &&
      (!options?.fields || options.fields.includes("group")) &&
      model.metadataBinding?.mode !== "manual" &&
      (!model.metadataBinding || sourceGroupIsTransportProvider);
    const sourceModel =
      shouldApplyMetadataGroup && properties?.group
        ? {
            ...model,
            group: resolveAppliedModelGroup(model.group, properties.group),
          }
        : model;

    return materializeModelMetadata(sourceModel, properties, {
      sourceRevision: store.metadataStore.sourceSnapshot.revision,
      appliedRuleIds: chain.map((rule) => rule.id),
      ...options,
    });
  }
  /**
   * Read an already persisted model field. Metadata rules are resolved only
   * during model materialization, never as a runtime fallback.
   */
  function getModelProperty<K extends keyof ModelMetadataProperties>(
    model: LlmModelInfo,
    propertyKey: K,
    defaultValue?: ModelMetadataProperties[K]
  ): ModelMetadataProperties[K] | undefined {
    return (
      ((model as unknown as Record<string, unknown>)[propertyKey as string] as
        ModelMetadataProperties[K] | undefined) ?? defaultValue
    );
  }

  /** 获取已持久化的模型分组。 */
  function getModelGroup(model: LlmModelInfo): string {
    return model.group || "未分组";
  }

  /**
   * 获取用于显示的图标路径
   */
  function getDisplayIconPath(iconPath: string): string {
    if (!iconPath) return "";
    const isWindowsAbsolutePath = /^[A-Za-z]:[\\/]/.test(iconPath);
    const isUnixAbsolutePath =
      iconPath.startsWith("/") && !iconPath.startsWith("/model-icons");

    if (isWindowsAbsolutePath || isUnixAbsolutePath) {
      return convertFileSrc(iconPath);
    }
    return iconPath;
  }

  /** 获取已持久化的模型图标。 */
  function getModelIcon(model: LlmModelInfo): string | null {
    return model.icon ? getDisplayIconPath(model.icon) : null;
  }

  /**
   * 导出完整 v3 配置（含外部源目录）
   */
  function exportStore(): string {
    return JSON.stringify(store.metadataStore, null, 2);
  }

  /**
   * 导出规则配置
   */
  function exportRules(): string {
    return JSON.stringify(
      {
        version: "2.0.0",
        rules: store.rules,
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    );
  }

  /**
   * 导入规则配置
   */
  async function importRules(jsonStr: string): Promise<boolean> {
    try {
      const data = JSON.parse(jsonStr);
      return store.importStore(data);
    } catch (e) {
      return false;
    }
  }

  /**
   * 按优先级排序规则
   */
  function sortByPriority() {
    // 编译后的规则顺序由共享核心定义，不能在 UI 层原地重排。
  }

  /**
   * 获取图标路径（简化版本）
   */
  /**
   * Static icon fallback for legacy, ID-only display contexts. It deliberately
   * does not read the mutable metadata catalog.
   */
  function getIconPath(modelId: string, provider?: string): string | undefined {
    return getBundledModelIconPath(modelId, provider);
  }

  return {
    // 状态
    rules: computed(() => store.rules),
    ruleSourceIndex: computed(() => store.ruleSourceIndex),
    isLoaded: computed(() => store.isLoaded),
    presetIcons: computed(() => store.presetIcons),
    enabledCount: computed(() => store.enabledCount),

    // 规则管理
    loadRules: store.loadRules,
    saveRules: store.saveRules,
    importStore: store.importStore,
    inspectImport: store.inspectImport,
    addRule: store.addRule,
    updateRule: store.updateRule,
    deleteRule: store.deleteRule,
    restoreBuiltinRule: store.restoreBuiltinRule,
    getRuleSource: store.getRuleSource,
    getRuleSourceInfo: store.getRuleSourceInfo,
    toggleRule: store.toggleRule,
    resetToDefaults: store.resetToDefaults,
    exportRules,
    exportStore,
    importRules,
    sortByPriority,
    getRulesByType: (matchType: ModelMetadataRule["matchType"]) =>
      store.rules.filter((r) => r.matchType === matchType),

    // 匹配与查询
    getMatchedRule: store.getMatchedRule,
    getExternalCatalog: store.getExternalCatalog,
    getExternalSourceState: store.getExternalSourceState,
    isExternalSourceEnabled: store.isExternalSourceEnabled,
    applyExternalCatalog: store.applyExternalCatalog,
    setExternalSourceEnabled: store.setExternalSourceEnabled,
    setExternalSourceAutoUpdate: store.setExternalSourceAutoUpdate,
    recordExternalSourceError: store.recordExternalSourceError,
    removeExternalCatalog: store.removeExternalCatalog,
    materializeModel,
    getModelProperty,
    getModelGroup,
    getModelIcon,
    getIconPath,

    // 工具函数
    getPresetIconPath: (path: string) => path,
    getDisplayIconPath,
    validateIconPath: (path: string) => isValidIconPath(path),
  };
}
