<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import { Star, Undo2, X, ChevronDown } from "lucide-vue-next";
import type { Asset, GalleryModule } from "@/types/asset-management";
import {
  generatedSources,
  setDiscarded,
  sourceNames,
  toggleFavorite,
  useGalleryAsset,
} from "../composables/useGalleryAsset";

const props = defineProps<{
  assetId: string;
  source?: GalleryModule;
  current?: Asset;
  matchedSources?: GalleryModule[];
}>();
const { asset, busy } = useGalleryAsset(props);
const choices = computed(() => {
  if (!asset.value) return [];
  return generatedSources(asset.value).flatMap((origin) => {
    const source = origin.sourceModule;
    if (
      (props.source && source !== props.source) ||
      (props.matchedSources && !props.matchedSources.includes(source))
    )
      return [];
    return [
      {
        source,
        discard: !origin.discardedAt,
        label: `${origin.discardedAt ? "恢复" : "弃用"} · ${sourceNames[source]}`,
      },
    ];
  });
});
const actions = computed(() => {
  const item = asset.value;
  if (!item) return [];
  const favorite = {
    id: "favorite",
    icon: Star,
    label: item.favoritedAt ? "取消收藏" : "收藏",
    pressed: !!item.favoritedAt,
    run: () =>
      toggleFavorite(item, choices.value.length ? props.source : undefined),
  };
  if (choices.value.length !== 1) return [favorite];
  const choice = choices.value[0];
  return [
    favorite,
    {
      id: "discard",
      icon: choice.discard ? X : Undo2,
      label: choice.label,
      pressed: undefined,
      run: () => pick(choice),
    },
  ];
});
function pick(choice: (typeof choices.value)[number]) {
  if (asset.value)
    void setDiscarded(asset.value, choice.source, choice.discard);
}
</script>
<template>
  <div
    v-if="asset && (asset.favoritedAt || choices.length)"
    class="gallery-marks"
    @click.stop
  >
    <template v-for="action in actions" :key="action.id">
      <slot :action="action" :busy="busy">
        <button
          type="button"
          :title="action.label"
          :aria-label="action.label"
          :aria-pressed="action.pressed"
          :disabled="busy"
          @click="action.run"
        >
          <component
            :is="action.icon"
            :size="16"
            :fill="action.pressed ? 'currentColor' : 'none'"
          />
        </button>
      </slot>
    </template>
    <el-dropdown
      v-if="choices.length > 1"
      trigger="click"
      :disabled="busy"
      :persistent="false"
    >
      <button
        type="button"
        :disabled="busy"
        title="按来源弃用或恢复"
        aria-label="按来源弃用或恢复"
      >
        <X :size="15" /><ChevronDown :size="12" />
      </button>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item
            v-for="choice in choices"
            :key="choice.source"
            @click="pick(choice)"
            >{{ choice.label }}</el-dropdown-item
          >
        </el-dropdown-menu>
      </template>
    </el-dropdown>
  </div>
</template>
<style scoped>
.gallery-marks {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  background: var(--floating-card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 25px;
  height: 25px;
  padding: 0 4px;
  border: 0;
  border-radius: 5px;
  cursor: pointer;
  background: transparent;
  color: var(--text-color);
}
button[aria-pressed="true"] {
  color: var(--el-color-warning);
}
button:hover:enabled {
  background: color-mix(in srgb, var(--el-color-primary) 14%, transparent);
  color: var(--el-color-primary);
}
button:disabled {
  cursor: wait;
  opacity: 0.6;
}
</style>
