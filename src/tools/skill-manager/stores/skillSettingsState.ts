// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  defaultSkillConfig,
  type SkillManagerConfig,
  type SkillSettingsSnapshot,
  type SkillSettingsSave,
} from "@/shared/runtime/skill-settings";
import { createVersionedSettingsState } from "@/services/versioned-settings-state";
export function createSkillSettingsState(
  client: {
    read(): Promise<SkillSettingsSnapshot>;
    save(command: SkillSettingsSave): Promise<{ revision: string }>;
  },
  onError: (error: unknown) => void
) {
  return createVersionedSettingsState<SkillManagerConfig>(
    defaultSkillConfig,
    client,
    onError,
    "技能配置"
  );
}
