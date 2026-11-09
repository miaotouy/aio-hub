import {
  distilleryConfig,
  ensureDistilleryConfig,
  saveDistilleryConfigDebounced,
  saveDistilleryConfig,
  resetDistilleryConfig,
} from "../config";
export { createDefaultWebDistilleryConfig } from "../config";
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
import type { RecipeMutation } from "@/shared/web-distillery/recipes";

import type {
  FetchResult,
  ApiInfo,
  SiteRecipe,
  ActionStep,
  WebDistilleryConfig,
} from "../types";

import type { DistilleryTaskSlot, DistilleryTaskState } from "../task-state";
import type { WebSearchItem } from "@/llm-apis/adapters/deepseek/tool-protocol";
interface WebDistilleryState {
  taskSlots: Partial<Record<DistilleryTaskSlot, DistilleryTaskState>>;
  resultOperationId: string;
  localInput: { content: string; fileName: string; url: string } | null;
  search: {
    query: string;
    count: number;
    needContent: boolean;
    results: WebSearchItem[];
    selectedIndex: number;
    hasSearched: boolean;
  };
  url: string;
  result: FetchResult | null;
  isLoading: boolean;
  activeTab: string; // 当前活跃的标签页
  currentRecipe: Partial<SiteRecipe> | null; // 当前编辑中的配方

  // 交互模式专属状态
  pickerMode: "idle" | "include" | "exclude" | "action";
  pickerActionIndex: number | null;
  hoveredElement: {
    selector: string;
    tagName: string;
    textPreview: string;
  } | null;
  recipeDraft: Partial<SiteRecipe> | null;
  recipeDraftRevision: string | null;
  recipePendingMutation: RecipeMutation | null;
  isDraftDirty: boolean;
  livePreviewContent: string | null;
  livePreviewQuality: number;
  livePreviewLoading: boolean;
  cachedDomSnapshot: string | null;
  activeToolTab: "rules" | "actions" | "preview";

  error: string | null;
  discoveredApis: ApiInfo[];
  isWebviewCreated: boolean;

  // 当前 iframe 内实际页面信息（导航后可能与初始 url 不同）
  currentPageUrl: string;
  currentPageTitle: string;
}

export const useWebDistilleryStore = defineStore("web-distillery", {
  state: (): WebDistilleryState => ({
    taskSlots: {},
    resultOperationId: "",
    localInput: null,
    search: {
      query: "",
      count: 10,
      needContent: false,
      results: [],
      selectedIndex: 0,
      hasSearched: false,
    },
    url: "",
    result: null,
    isLoading: false,
    activeTab: "workbench",
    currentRecipe: null,

    // 交互模式初始状态
    pickerMode: "idle",
    pickerActionIndex: null,
    hoveredElement: null,
    recipeDraft: null,
    recipeDraftRevision: null,
    recipePendingMutation: null,
    isDraftDirty: false,
    livePreviewContent: null,
    livePreviewQuality: 0,
    livePreviewLoading: false,
    cachedDomSnapshot: null,
    activeToolTab: "rules",

    error: null,
    discoveredApis: [],
    isWebviewCreated: false,

    currentPageUrl: "",
    currentPageTitle: "",
  }),

  getters: {
    config: () => distilleryConfig.value,
    extractionRules: () => distilleryConfig.value.extractionRules,
  },

  actions: {
    async init() {
      const config = await ensureDistilleryConfig();
      if (!this.url) this.url = config.lastUrl;
    },
    updateConfig(partial: Partial<WebDistilleryConfig>) {
      Object.assign(this.config, partial);
      saveDistilleryConfigDebounced();
    },

    saveConfigDebounced() {
      saveDistilleryConfigDebounced();
    },

    async resetConfig() {
      await resetDistilleryConfig();
      this.url = this.config.lastUrl;
    },

    async saveConfig() {
      this.config.lastUrl = this.url;
      if (this.result?.format) {
        this.config.defaultFormat = this.result.format;
      }
      await saveDistilleryConfig();
    },

    /** 切换到交互模式 */
    switchToInteractive() {
      this.activeTab = "interactive";
      if (!this.recipeDraft) {
        this.initRecipeDraft();
      }
    },

    initRecipeDraft() {
      const domain = this.url ? new URL(this.url).hostname : "";
      this.recipeDraftRevision = null;
      this.recipePendingMutation = null;
      this.recipeDraft = {
        id: crypto.randomUUID(),
        name: domain || "未命名配方",
        domain: domain,
        pathPattern: "*",
        extractSelectors: [],
        excludeSelectors: [],
        actions: [],
      };
      this.isDraftDirty = false;
    },

    setCurrentRecipe(
      recipe: Partial<SiteRecipe> | null,
      revision: string | null = null
    ) {
      const data = recipe ? JSON.parse(JSON.stringify(recipe)) : null;
      this.currentRecipe = data;
      this.recipeDraft = data ? JSON.parse(JSON.stringify(data)) : null;
      this.recipeDraftRevision = revision;
      this.recipePendingMutation = null;
      this.isDraftDirty = false;
    },

    setPickerMode(
      mode: "idle" | "include" | "exclude" | "action",
      actionIndex: number | null = null
    ) {
      this.pickerMode = mode;
      this.pickerActionIndex = actionIndex;
    },

    setHoveredElement(
      element: { selector: string; tagName: string; textPreview: string } | null
    ) {
      this.hoveredElement = element;
    },

    updateRecipeDraft(updates: Partial<SiteRecipe>) {
      if (this.recipeDraft) {
        this.recipeDraft = { ...this.recipeDraft, ...updates };
        this.isDraftDirty = true;
      }
    },

    setUrl(url: string) {
      this.url = url;
      this.config.lastUrl = this.url;
      if (this.result?.format) this.config.defaultFormat = this.result.format;
      this.saveConfigDebounced();
    },

    setLoading(loading: boolean) {
      this.isLoading = loading;
    },

    setResult(result: FetchResult) {
      this.result = result;
      this.error = null;
      this.config.lastUrl = this.url;
      if (this.result?.format) this.config.defaultFormat = this.result.format;
      this.saveConfigDebounced();
    },

    setError(error: string) {
      this.error = error;
      this.result = null;
    },

    addDiscoveredApi(api: ApiInfo) {
      if (!this.discoveredApis.find((a) => a.url === api.url)) {
        this.discoveredApis.push(api);
      }
    },

    clearDiscoveredApis() {
      this.discoveredApis = [];
    },

    setWebviewCreated(created: boolean) {
      this.isWebviewCreated = created;
    },

    setCurrentPage(url: string, title: string) {
      this.currentPageUrl = url;
      this.currentPageTitle = title;
    },

    // =========== 动作序列管理 ===========

    /** 添加一个动作步骤 */
    addAction(step: ActionStep) {
      if (!this.recipeDraft) return;
      const draft = { ...this.recipeDraft };
      draft.actions = [...(draft.actions || []), step];
      this.recipeDraft = draft;
      this.isDraftDirty = true;
    },

    /** 删除一个动作步骤 */
    removeAction(index: number) {
      if (!this.recipeDraft?.actions) return;
      const draft = { ...this.recipeDraft };
      draft.actions = draft.actions!.filter((_, i) => i !== index);
      this.recipeDraft = draft;
      this.isDraftDirty = true;
    },

    /** 更新一个动作步骤 */
    updateAction(index: number, step: ActionStep) {
      if (!this.recipeDraft?.actions) return;
      const draft = { ...this.recipeDraft };
      draft.actions = [...draft.actions!];
      draft.actions[index] = step;
      this.recipeDraft = draft;
      this.isDraftDirty = true;
    },

    /** 重排动作序列 */
    reorderActions(fromIndex: number, toIndex: number) {
      if (!this.recipeDraft?.actions) return;
      const draft = { ...this.recipeDraft };
      const actions = [...draft.actions!];
      const [moved] = actions.splice(fromIndex, 1);
      actions.splice(toIndex, 0, moved);
      draft.actions = actions;
      this.recipeDraft = draft;
      this.isDraftDirty = true;
    },

    // =========== 实时预览 ===========

    /** 设置预览内容 */
    setLivePreview(content: string, quality: number) {
      this.livePreviewContent = content;
      this.livePreviewQuality = quality;
      this.livePreviewLoading = false;
    },

    /** 设置预览加载状态 */
    setLivePreviewLoading(loading: boolean) {
      this.livePreviewLoading = loading;
    },

    /** 缓存 DOM 快照 */
    setCachedDomSnapshot(html: string) {
      this.cachedDomSnapshot = html;
    },
  },
});
