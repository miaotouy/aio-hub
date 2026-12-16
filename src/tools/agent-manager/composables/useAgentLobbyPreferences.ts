// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, shallowRef } from "vue";
import { createConfigManager } from "@/utils/configManager";
import { customMessage } from "@/utils/customMessage";
import {
  lobbyPreferences,
  moveToGroup,
  type LobbyPreferences,
} from "../utils/agentLobby";

const config = createConfigManager<LobbyPreferences>({
  moduleName: "agent-manager",
  fileName: "lobby.json",
  createDefault: lobbyPreferences,
  mergeConfig: (_, data) => lobbyPreferences(data),
  debounceDelay: 250,
});
const preferences = shallowRef(lobbyPreferences());
const ready = ref(false);
let loading: Promise<void> | undefined;
function load() {
  return (loading ??= config
    .load({ throwOnError: true })
    .then((data) => {
      preferences.value = data;
      ready.value = true;
    })
    .catch(() => {
      loading = undefined;
      customMessage.error("读取大厅偏好失败，请检查配置后重新打开大厅");
    }));
}
function update(changes: Partial<LobbyPreferences>) {
  if (!ready.value) return;
  preferences.value = { ...preferences.value, ...changes };
  config.saveDebounced(preferences.value, () =>
    customMessage.error("大厅偏好保存失败，请检查数据目录的写入权限")
  );
}
export function useAgentLobbyPreferences() {
  void load();
  return { preferences, ready, update };
}

// 只响应管理菜单确认成功的删除；仓储刷新和搜索都可能暂时看不到角色。
export async function forgetLobbyAgent(id: string) {
  await load();
  const { pinnedIds, groups } = preferences.value;
  if (
    !pinnedIds.includes(id) &&
    !groups.some((group) => group.agentIds.includes(id))
  )
    return;
  update({
    pinnedIds: pinnedIds.filter((key) => key !== id),
    groups: moveToGroup(groups, id, "ungrouped"),
  });
}
