// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SettingItem } from "../types/settings-renderer";
import type { AssetSidecarAction } from "../types/asset-management";
import { shallowRef, type Component } from "vue";
import type { DetachableComponentRegistration } from "../types/detachable";
import type { ToolPageMetadata } from "./tool-definition";
import type { AgentEditorSectionId } from "./agent-editor";

export interface AgentConfigSectionContribution {
  id: string;
  moduleId: string;
  title: string;
  keywords: string;
  targetSectionId: AgentEditorSectionId;
  order?: number;
  component: () => Promise<any>;
}

export interface ToolConfig extends ToolPageMetadata {
  icon: Component;
  component: () => Promise<any>; // 组件动态导入函数
}

/** Local view contributions. Service instances and their lifecycle live in Bun. */
export interface ToolPresentation {
  id: string;
  toolConfig?: ToolConfig;
  settingsSchema?: SettingItem<any>[];
  getAssetSidecarActions?(): AssetSidecarAction[];
  detachableComponents?: Record<string, DetachableComponentRegistration>;
  agentConfigSections?: AgentConfigSectionContribution[];
}

class ToolPresentationRegistry {
  private entries = new Map<string, ToolPresentation>();
  private revision = shallowRef(0);
  register(presentation: ToolPresentation) {
    // HMR can replace a view contribution without restarting its service.
    this.entries.set(presentation.id, presentation);
    this.revision.value++;
  }
  get(id: string) {
    return this.entries.get(id);
  }
  getAgentConfigSections(): AgentConfigSectionContribution[] {
    void this.revision.value;
    return [...this.entries.values()]
      .flatMap((entry) => entry.agentConfigSections ?? [])
      .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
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
