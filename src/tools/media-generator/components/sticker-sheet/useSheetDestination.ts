// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { computed, ref, watch, watchEffect } from "vue";
import type { SheetProfile, SheetOrigin } from "@/composables/useStickerSheet";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";
import { useMaterialOwners } from "@/tools/llm-chat/components/materials/chatMaterials";
import { useUserProfileStore } from "@/tools/user-profile-manager/stores/userProfileStore";
import { resolveProfileAvatarPath } from "@/tools/user-profile-manager/utils/profileAssetUtils";
import { groupProblem, type SheetTarget } from "./stickerSheet";

export const locations = {
  export: "本地文件夹",
  public: "公共图库",
  profile: "用户资产",
  agent: "角色素材",
};

function ownerOptions(
  owners: (SheetProfile & { icon?: string })[],
  agent: boolean
) {
  const name = (item: SheetProfile) => item.displayName || item.name;
  const names = new Set<string>(),
    duplicates = new Set<string>();
  for (const item of owners) {
    if (names.has(name(item))) duplicates.add(name(item));
    names.add(name(item));
  }
  return owners.map((item) => {
    const label = name(item);
    const detail = duplicates.has(label) ? item.id.slice(-8) : "";
    return {
      id: item.id,
      label,
      detail,
      title: detail ? `${label} · ${item.id}` : label,
      avatar:
        (agent
          ? resolveAgentAvatarPath(item)
          : resolveProfileAvatarPath(item)) || "",
    };
  });
}

export function useSheetDestination(
  managedProfile?: SheetProfile,
  origin?: SheetOrigin
) {
  const agents = useAgentStore(),
    profiles = useUserProfileStore();
  const chat = useMaterialOwners();
  const target = ref<SheetTarget["kind"]>(
    origin?.kind ?? (managedProfile ? "profile" : "export")
  );
  const agentId = ref(origin?.kind === "agent" ? origin.id : ""),
    profileId = ref(
      origin?.kind === "profile" ? origin.id : (managedProfile?.id ?? "")
    );
  const group = ref("default"),
    createGroup = ref(false);
  const loading = ref({ agent: false, profile: false });
  const failed = ref({ agent: false, profile: false });
  async function load(kind: "agent" | "profile") {
    loading.value[kind] = true;
    // 只读已有角色，空仓库也无需触发聊天首次启动的默认角色创建。
    const ok =
      kind === "agent"
        ? await agents.loadAgents(true)
        : await profiles.loadProfiles();
    failed.value[kind] = !ok;
    loading.value[kind] = false;
  }
  watch(
    target,
    (kind) => {
      if (
        kind === "agent" &&
        !agents.sortedAgents.length &&
        !loading.value.agent
      )
        void load("agent");
      if (
        kind === "profile" &&
        !profiles.sortedProfiles.length &&
        !loading.value.profile
      )
        void load("profile");
    },
    { immediate: true }
  );

  // 只补空缺；保留已选 ID，即使对象被删除也让用户自己重新选择。
  watchEffect(() => {
    if (target.value === "agent" && !agentId.value && chat.agent.value)
      agentId.value = chat.agent.value.id;
    if (
      target.value === "profile" &&
      !profileId.value &&
      !loading.value.agent &&
      !loading.value.profile &&
      chat.profile.value
    )
      profileId.value = chat.profile.value.id;
  });
  const agent = computed(() => agents.getAgentById(agentId.value));
  const groups = computed(() =>
    [...(agent.value?.assetGroups ?? [])].sort(
      (a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)
    )
  );
  function selectGroup(value: string) {
    group.value = value;
    createGroup.value = false;
  }
  function newGroup() {
    group.value = "";
    createGroup.value = true;
  }
  watch(agentId, () => selectGroup("default"), { flush: "sync" });

  const ownerKind = computed(() =>
    target.value === "agent" || target.value === "profile"
      ? target.value
      : undefined
  );
  const ownerLabel = computed(() =>
    target.value === "agent" ? "角色" : "用户"
  );
  const ownerId = computed({
    get: () => (target.value === "agent" ? agentId.value : profileId.value),
    set: (id: string) => {
      if (target.value === "agent") agentId.value = id;
      else if (target.value === "profile") profileId.value = id;
    },
  });
  const options = computed(() =>
    target.value === "agent"
      ? ownerOptions(agents.sortedAgents, true)
      : ownerOptions(profiles.sortedProfiles, false)
  );
  const owner = computed(() =>
    options.value.find((item) => item.id === ownerId.value)
  );
  const pending = computed(
    () => !!ownerKind.value && loading.value[ownerKind.value]
  );
  const loadFailed = computed(
    () => !!ownerKind.value && failed.value[ownerKind.value]
  );
  const problem = computed(() => {
    if (!ownerKind.value || pending.value) return "";
    if (loadFailed.value) return `${ownerLabel.value}列表加载失败`;
    if (ownerId.value && !owner.value)
      return `目标${ownerLabel.value}已删除，请重新选择`;
    if (!options.value.length) return `暂无可用${ownerLabel.value}`;
    if (target.value === "agent")
      return groupProblem(
        groups.value,
        createGroup.value ? group.value.trim() : group.value,
        createGroup.value
      );
    return "";
  });
  const destination = computed<
    Exclude<SheetTarget, { kind: "export" }> | { kind: "export" } | undefined
  >(() => {
    if (pending.value || problem.value || (ownerKind.value && !owner.value))
      return;
    if (target.value === "agent")
      return {
        kind: "agent",
        id: agentId.value,
        group: createGroup.value ? group.value.trim() : group.value,
        createGroup: createGroup.value,
      };
    if (target.value === "profile")
      return { kind: "profile", id: profileId.value };
    return { kind: target.value };
  });
  return {
    target,
    agentId,
    ownerKind,
    ownerLabel,
    ownerId,
    options,
    owner,
    groups,
    group,
    selectGroup,
    createGroup,
    newGroup,
    pending,
    loadFailed,
    load,
    problem,
    destination,
  };
}
