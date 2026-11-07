// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SettingItem } from "../types/settings-renderer";
import type { AssetSidecarAction } from "../types/asset-management";
import type { Component } from "vue";
import type { DetachableComponentRegistration } from "../types/detachable";

export interface ToolConfig {
  name: string;
  path: string;
  icon: Component;
  component: () => Promise<any>; // 组件动态导入函数
  description?: string;
  category?: string | string[];
  /**
   * 工具版本号（语义化版本）
   * 用于标识工具的当前版本，便于追踪重大变更和架构迭代。
   * @example '2.0.0'
   */
  version: string;
  /**
   * 工具运行模式
   * - 'main-only': 仅在主窗口运行（默认，保守策略）
   * - 'any': 可以在任何窗口（包括分离窗口）运行
   */
  runMode?: "main-only" | "any";
}

/** Local view contributions. Service instances and their lifecycle live in Bun. */
export interface ToolPresentation {
  id: string;
  toolConfig?: ToolConfig;
  settingsSchema?: SettingItem<any>[];
  getAssetSidecarActions?(): AssetSidecarAction[];
  detachableComponents?: Record<string, DetachableComponentRegistration>;
}

class ToolPresentationRegistry {
  private entries = new Map<string, ToolPresentation>();
  register(presentation: ToolPresentation) {
    // HMR can replace a view contribution without restarting its service.
    this.entries.set(presentation.id, presentation);
  }
  get(id: string) {
    return this.entries.get(id);
  }
  getAssetSidecarActions(): AssetSidecarAction[] {
    return [...this.entries.values()].flatMap(
      (view) => view.getAssetSidecarActions?.() ?? []
    );
  }
  getDetachableComponents(): Record<string, DetachableComponentRegistration> {
    const result: Record<string, DetachableComponentRegistration> = {};
    for (const presentation of this.entries.values()) {
      for (const [id, component] of Object.entries(
        presentation.detachableComponents ?? {}
      )) {
        if (Object.prototype.hasOwnProperty.call(result, id))
          throw new Error("分离视图标识重复：" + id);
        result[id] = component;
      }
    }
    return result;
  }
}
export const toolPresentationRegistry = new ToolPresentationRegistry();
