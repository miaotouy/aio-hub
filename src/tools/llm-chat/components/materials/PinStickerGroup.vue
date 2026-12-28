<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { Pin } from "lucide-vue-next";
import type { ProfileStickerPack } from "@/shared/user-profiles/types";
import { getLibraryCatalog } from "@/services/imageLibrary";
import { useUserProfileStore } from "@/tools/user-profile-manager/stores/userProfileStore";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  saveStickerPack,
  stickerPackKey,
  editStickerPacks,
  stickerSourceGroups,
} from "./stickerPacks";
import { useMaterialOwners } from "./chatMaterials";
import StickerPackDialog from "./StickerPackDialog.vue";

const props = defineProps<{
  libraryId: string;
  group: { uid?: string; id: string; displayName: string };
  profileId?: string;
  inMenu?: boolean;
}>();
const emit = defineEmits<{
  "open-cover": [target: { profileId: string; pack: ProfileStickerPack }];
}>();
const { profile } = useMaterialOwners();
const profiles = useUserProfileStore();
const target = computed(() =>
  props.profileId ? profiles.getProfileById(props.profileId) : profile.value
);
const pack = computed(() => ({
  libraryId: props.libraryId,
  groupUid: props.group.uid ?? (props.group.id || "default"),
  name: props.group.displayName,
}));
const pinned = computed(() =>
  target.value?.stickerPacks?.find(
    (entry) => stickerPackKey(entry) === stickerPackKey(pack.value)
  )
);
const cover = ref<{ profileId: string; pack: ProfileStickerPack }>();
const busy = ref(false);
const errors = createModuleErrorHandler("PinStickerGroup");

async function togglePin() {
  const profileId = target.value?.id;
  if (!profileId || busy.value) return;
  const current = pack.value;
  const key = stickerPackKey(current);
  busy.value = true;
  try {
    if (pinned.value)
      await editStickerPacks(profileId, (packs) =>
        packs.filter((entry) => stickerPackKey(entry) !== key)
      );
    else {
      const catalog = await getLibraryCatalog(current.libraryId);
      const group =
        catalog &&
        stickerSourceGroups(catalog.assetGroups ?? []).find(
          (item) => item.uid === current.groupUid
        );
      if (!group) throw new Error("请先保存该分组");
      await saveStickerPack(profileId, { ...current, name: group.displayName });
    }
  } catch (error) {
    errors.error(error, "表情分组保存失败，请重试");
  } finally {
    busy.value = false;
  }
}

function openCover() {
  if (!target.value || !pinned.value) return;
  const value = { profileId: target.value.id, pack: pinned.value };
  if (props.inMenu) emit("open-cover", value);
  else cover.value = value;
}
</script>

<template>
  <template v-if="inMenu">
    <el-dropdown-item :disabled="!target || busy" @click="togglePin">
      <Pin :size="14" aria-hidden="true" />{{
        pinned ? "取消固定" : "固定到表情面板"
      }}
    </el-dropdown-item>
    <el-dropdown-item v-if="pinned" :disabled="busy" @click="openCover"
      >设置封面</el-dropdown-item
    >
  </template>
  <template v-else>
    <el-button
      size="small"
      :title="target ? undefined : '请先选择用户档案'"
      :disabled="!target"
      :loading="busy"
      @click="togglePin"
    >
      <Pin :size="14" aria-hidden="true" />{{
        pinned ? "取消固定" : "固定到表情面板"
      }}
    </el-button>
    <el-button
      v-if="target && pinned"
      size="small"
      :disabled="busy"
      @click="openCover"
      >设置封面</el-button
    >
    <StickerPackDialog
      v-if="cover"
      :profile-id="cover.profileId"
      :pack="cover.pack"
      mode="cover"
      @close="cover = undefined"
    />
  </template>
</template>
