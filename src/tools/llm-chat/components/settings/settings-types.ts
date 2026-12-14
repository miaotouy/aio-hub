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
 * @deprecated 请使用 "@/types/settings-renderer" 中的定义
 */
export * from "@/types/settings-renderer";
import type {
  SettingItem as GenericSettingItem,
  SettingsSection as GenericSettingsSection,
} from "@/types/settings-renderer";
import type { ChatSettings } from "../../../../shared/chat/types/settings";

/** 搜索与普通浏览共用设置项的启用条件。 */
export type SettingItem = GenericSettingItem<ChatSettings> & {
  prerequisites?: (s: ChatSettings) => { id: string; hint: string }[];
};

export type SettingsSection = Omit<
  GenericSettingsSection<ChatSettings>,
  "items"
> & { items: SettingItem[] };
