<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { getLibraryCatalog, listLibraryOwners } from "@/services/imageLibrary";
import type { ProfileStickerPack } from "@/shared/user-profiles/types";
import { profileLibrary } from "@/shared/agents/library";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useUserProfileStore } from "@/tools/user-profile-manager/stores/userProfileStore";
import {
  loadStickerGroups,
  saveStickerPack,
  stickerPackKey,
  stickerSourceGroups,
} from "./stickerPacks";
import type { ChatMaterial } from "./chatMaterials";

const props = defineProps<{
  profileId: string;
  mode: "add" | "replace" | "cover";
  pack?: ProfileStickerPack;
}>();
const emit = defineEmits<{ close: [] }>();
const errors = createModuleErrorHandler("StickerPackDialog");
const profiles = useUserProfileStore();
const owners = ref<Awaited<ReturnType<typeof listLibraryOwners>>>([]);
const library = ref("");
const group = ref("");
const groups = ref<ReturnType<typeof stickerSourceGroups>>([]);
const pictures = ref<ChatMaterial[]>([]);
const cover = ref(props.pack?.coverEntryId ?? "");
const loading = ref(false);
const saving = ref(false);
const failure = ref("");
const title = computed(
  () =>
    ({
      add: "固定表情分组",
      replace: "重新选择表情分组",
      cover: "设置表情封面",
    })[props.mode]
);
const selectedGroup = computed(() =>
  groups.value.find((item) => item.uid === group.value)
);
const alreadyPinned = computed(
  () =>
    new Set(
      profiles
        .getProfileById(props.profileId)
        ?.stickerPacks?.map(stickerPackKey) ?? []
    )
);
let revision = 0;

async function loadOwners() {
  const request = ++revision;
  loading.value = true;
  failure.value = "";
  try {
    const result = await listLibraryOwners();
    if (request !== revision) return;
    owners.value = result;
    library.value =
      (
        result.find((owner) => owner.id === profileLibrary(props.profileId)) ??
        result[0]
      )?.id ?? "";
  } catch (error) {
    if (request === revision) failure.value = "素材库读取失败";
    errors.handle(error, { showToUser: false });
  } finally {
    if (request === revision) loading.value = false;
  }
}

async function loadGroups() {
  group.value = "";
  groups.value = [];
  if (!library.value) return;
  const request = ++revision;
  loading.value = true;
  failure.value = "";
  try {
    const catalog = await getLibraryCatalog(library.value);
    if (request !== revision) return;
    if (!catalog) {
      failure.value = "素材库已移除，请选择其他素材库";
      return;
    }
    groups.value = stickerSourceGroups(catalog.assetGroups ?? []);
  } catch (error) {
    if (request === revision) failure.value = "素材分组读取失败";
    errors.handle(error, { showToUser: false });
  } finally {
    if (request === revision) loading.value = false;
  }
}

async function loadCovers() {
  const pack = props.pack;
  if (!pack) return;
  const request = ++revision;
  loading.value = true;
  failure.value = "";
  try {
    const { groups, failed } = await loadStickerGroups(
      pack.libraryId,
      new Set([pack.groupUid])
    );
    if (request !== revision) return;
    const selected = groups.find((item) => item.uid === pack.groupUid);
    if (!selected) {
      failure.value = "该表情分组已移除";
      return;
    }
    if (failed) failure.value = "部分图片读取失败";
    pictures.value = selected.images.filter((image) => image.entryId);
    if (!pictures.value.some((image) => image.entryId === cover.value))
      cover.value = "";
  } catch (error) {
    if (request === revision) failure.value = "表情分组读取失败";
    errors.handle(error, { showToUser: false });
  } finally {
    if (request === revision) loading.value = false;
  }
}

async function save() {
  const selected = selectedGroup.value;
  const pack =
    props.mode === "cover" && props.pack
      ? { ...props.pack, coverEntryId: cover.value || undefined }
      : selected
        ? {
            libraryId: library.value,
            groupUid: selected.uid,
            name: selected.displayName,
          }
        : undefined;
  if (!pack || saving.value) return;
  saving.value = true;
  try {
    await saveStickerPack(
      props.profileId,
      pack,
      props.pack && stickerPackKey(props.pack)
    );
    saving.value = false;
    emit("close");
  } catch (error) {
    errors.error(error, "表情分组保存失败，请重试");
  } finally {
    saving.value = false;
  }
}

watch(library, loadGroups);
onMounted(() => {
  void (props.mode === "cover" ? loadCovers() : loadOwners());
});
onBeforeUnmount(() => {
  revision++;
});
</script>

<template>
  <BaseDialog
    :model-value="true"
    :title="title"
    width="420px"
    :before-close="() => !saving"
    @update:model-value="emit('close')"
  >
    <template #content>
      <div class="pack-picker">
        <template v-if="mode === 'cover'">
          <el-radio-group v-model="cover" aria-label="封面">
            <el-radio-button value="">自动封面</el-radio-button>
          </el-radio-group>
          <div class="covers">
            <button
              v-for="image in pictures"
              :key="image.entryId"
              type="button"
              :aria-label="image.handle || image.name"
              :title="image.handle || image.name"
              :aria-pressed="image.entryId === cover"
              @click="cover = image.entryId!"
            >
              <img :src="image.src" alt="" loading="lazy" />
            </button>
          </div>
        </template>
        <template v-else>
          <label>
            素材库
            <el-select v-model="library" aria-label="素材库">
              <el-option
                v-for="owner in owners"
                :key="owner.id"
                :label="owner.displayName || owner.name"
                :value="owner.id"
              />
            </el-select>
          </label>
          <label>
            分组
            <el-select
              v-model="group"
              aria-label="分组"
              :disabled="loading || !groups.length"
            >
              <el-option
                v-for="item in groups"
                :key="item.uid"
                :label="item.displayName"
                :value="item.uid"
                :disabled="
                  alreadyPinned.has(
                    stickerPackKey({ libraryId: library, groupUid: item.uid })
                  )
                "
              />
            </el-select>
          </label>
        </template>
        <p v-if="loading" role="status">正在读取素材…</p>
        <div v-else-if="failure" role="alert">
          {{ failure }}
          <el-button
            link
            type="primary"
            @click="
              mode === 'cover'
                ? loadCovers()
                : owners.length
                  ? loadGroups()
                  : loadOwners()
            "
            >重试</el-button
          >
        </div>
      </div>
    </template>
    <template #footer>
      <el-button :disabled="saving" @click="emit('close')">取消</el-button>
      <el-button
        type="primary"
        :loading="saving"
        :disabled="
          loading ||
          (mode === 'cover' ? !!failure && !pictures.length : !selectedGroup)
        "
        @click="save"
        >{{ mode === "add" ? "固定" : "保存" }}</el-button
      >
    </template>
  </BaseDialog>
</template>

<style scoped>
.pack-picker,
.pack-picker label {
  display: grid;
  gap: 6px;
}
.pack-picker {
  gap: 12px;
}
.covers {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(52px, 1fr));
  gap: 6px;
}
.covers button {
  display: grid;
  place-items: center;
  height: 52px;
  padding: 3px;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  background: var(--card-bg);
  cursor: pointer;
}
.covers button[aria-pressed="true"] {
  border-color: var(--primary-color);
}
.covers img {
  width: 100%;
  height: 44px;
  object-fit: contain;
}
</style>
