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
 * skillManagerStore — 技能管理 Store
 *
 * 管理 Skill 的配置和运行时状态。
 * 配置从共享后台读取，窗口只保留编辑投影。
 */
import { defineStore } from "pinia";
import { ref, computed, onScopeDispose } from "vue";
import type { SkillManifest, BuiltinInstallInfo } from "../types";

export type { SkillManagerConfig } from "@/shared/runtime/skill-settings";
import type { SkillManagerConfig } from "@/shared/runtime/skill-settings";
import { createSkillSettingsState } from "./skillSettingsState";
import { backendSkillSettingsClient } from "@/services/backend-skills-client";
import { listen } from "@/platform/native/events";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const errors = createModuleErrorHandler("skill-manager/settings");

import type { BundleMetadata } from "../types";

export const useSkillManagerStore = defineStore("skill-manager", () => {
  const settings = createSkillSettingsState(
    backendSkillSettingsClient,
    (error) => errors.handle(error, { showToUser: false })
  );
  const { config } = settings;
  let stopped = false,
    unlisten: (() => void) | undefined;
  void listen("skill-settings://changed", () => {
    void settings.refresh();
  })
    .then((stop) => {
      if (stopped) stop();
      else unlisten = stop;
    })
    .catch((error) => errors.handle(error, { showToUser: false }));
  onScopeDispose(() => {
    stopped = true;
    unlisten?.();
    settings.stop();
  });
  const manifests = ref<SkillManifest[]>([]);
  const bundles = ref<BundleMetadata[]>([]);
  const scanStatus = ref<"idle" | "scanning" | "ready" | "error">("idle");
  const activeSkillNames = ref<Set<string>>(new Set());

  /** 已启用的 Skill 清单（过滤掉禁用的，以及所属 Bundle 被禁用的） */
  const enabledManifests = computed(() => {
    if (!config.value.enabled) return [];
    return manifests.value.filter((m) => {
      // 检查 skill 自身是否被禁用
      if (config.value.disabledSkillIds.includes(m.name)) {
        return false;
      }
      // 检查所属 Bundle 是否被禁用
      if (m.source.startsWith("bundle:")) {
        const bundleName = m.source.substring("bundle:".length);
        if (config.value.disabledBundleIds.includes(bundleName)) {
          return false;
        }
      }
      return true;
    });
  });

  /** 已安装的 Skill 名称列表 */
  const installedSkillNames = computed(() =>
    manifests.value.map((m) => m.name)
  );

  async function loadConfig() {
    if (!(await settings.refresh()))
      throw new Error(
        settings.error.value || "技能配置有未保存的编辑，请先保存或重新加载"
      );
  }
  const saveConfig = settings.save;

  /** 更新配置并持久化 */
  async function updateConfig(updates: Partial<SkillManagerConfig>) {
    Object.assign(config.value, updates);
    return await saveConfig();
  }

  /** 设置已扫描的清单 */
  function setManifests(list: SkillManifest[]) {
    manifests.value = list;
    activeSkillNames.value = new Set(
      [...activeSkillNames.value].filter((name) =>
        list.some((manifest) => manifest.name === name)
      )
    );
  }

  /** 设置扫描状态 */
  function setScanStatus(status: "idle" | "scanning" | "ready" | "error") {
    scanStatus.value = status;
  }

  /** 设置技能激活状态 */
  function setSkillActive(name: string, active: boolean) {
    const newSet = new Set(activeSkillNames.value);
    if (active) {
      newSet.add(name);
    } else {
      newSet.delete(name);
    }
    activeSkillNames.value = newSet;
  }

  /** 切换技能启用/禁用 */
  function toggleSkill(name: string) {
    const idx = config.value.disabledSkillIds.indexOf(name);
    if (idx >= 0) {
      config.value.disabledSkillIds.splice(idx, 1);
    } else {
      config.value.disabledSkillIds.push(name);
    }
    return saveConfig();
  }

  /** 切换 Bundle 启用/禁用 */
  function toggleBundle(bundleName: string) {
    const idx = config.value.disabledBundleIds.indexOf(bundleName);
    if (idx >= 0) {
      config.value.disabledBundleIds.splice(idx, 1);
    } else {
      config.value.disabledBundleIds.push(bundleName);
    }
    return saveConfig();
  }

  /** 判断 Bundle 是否启用 */
  function isBundleEnabled(bundleName: string): boolean {
    return !config.value.disabledBundleIds.includes(bundleName);
  }

  /** 获取 Skill 所属的 Bundle */
  function getBundleForSkill(skillName: string): BundleMetadata | undefined {
    const manifest = manifests.value.find((m) => m.name === skillName);
    if (manifest && manifest.source.startsWith("bundle:")) {
      const bundleName = manifest.source.substring("bundle:".length);
      return bundles.value.find((b) => b.name === bundleName);
    }
    return undefined;
  }

  /** 判断技能是否启用 */
  function isSkillEnabled(name: string): boolean {
    return !config.value.disabledSkillIds.includes(name);
  }

  /** 判断技能是否已激活 */
  function isSkillActive(name: string): boolean {
    return activeSkillNames.value.has(name);
  }

  /** 判断是否为内置释出的 Skill */
  function isBuiltinInstalled(skillName: string): boolean {
    return (
      !!config.value.builtinInstallRecords[skillName] &&
      manifests.value.some((manifest) => manifest.name === skillName)
    );
  }

  /** 获取安装信息 */
  function getInstallInfo(skillName: string): BuiltinInstallInfo | undefined {
    return config.value.builtinInstallRecords[skillName];
  }

  /** 重置激活状态（对话轮次结束） */
  function resetActivation() {
    activeSkillNames.value = new Set();
  }

  return {
    config,
    configReady: settings.ready,
    configLoading: settings.loading,
    configSaving: settings.saving,
    configError: settings.error,
    configDirty: settings.dirty,
    configPending: settings.hasPendingSave,
    retryConfig: settings.retry,
    reloadConfig: () => settings.refresh(true),
    manifests,
    bundles,
    scanStatus,
    activeSkillNames,
    enabledManifests,
    installedSkillNames,
    loadConfig,
    saveConfig,
    updateConfig,
    setManifests,
    setScanStatus,
    setSkillActive,
    toggleSkill,
    toggleBundle,
    isBundleEnabled,
    getBundleForSkill,
    isSkillEnabled,
    isSkillActive,
    resetActivation,
    isBuiltinInstalled,
    getInstallInfo,
  };
});
