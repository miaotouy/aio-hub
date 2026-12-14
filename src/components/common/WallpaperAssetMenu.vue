<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref } from "vue";
import { Wallpaper } from "lucide-vue-next";
import type { Asset } from "@/types/asset-management";
import {
  canUseAssetAsWallpaper,
  performWallpaperAssetAction,
} from "@/utils/wallpaperAssets";

const props = defineProps<{ asset: Asset }>();
const busy = ref(false);
const menuOpen = ref(false);
async function run(action: "set" | "add") {
  if (busy.value) return;
  busy.value = true;
  try {
    await performWallpaperAssetAction(action, [props.asset]);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <el-tooltip
    v-if="canUseAssetAsWallpaper(asset)"
    content="壁纸操作"
    placement="top"
    :disabled="menuOpen || busy"
    :show-after="500"
  >
    <el-dropdown
      :persistent="false"
      trigger="click"
      @visible-change="menuOpen = $event"
      @click.stop
    >
      <slot :busy="busy">
        <el-button
          circle
          size="small"
          :loading="busy"
          :disabled="busy"
          aria-label="壁纸操作"
          @click.stop
        >
          <el-icon><Wallpaper /></el-icon>
        </el-button>
      </slot>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item :disabled="busy" @click="run('set')"
            >设为壁纸</el-dropdown-item
          >
          <el-dropdown-item :disabled="busy" @click="run('add')"
            >加入壁纸目录</el-dropdown-item
          >
        </el-dropdown-menu>
      </template>
    </el-dropdown>
  </el-tooltip>
</template>
