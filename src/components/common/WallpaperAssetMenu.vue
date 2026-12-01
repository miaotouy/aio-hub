<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref } from "vue";
import { Picture } from "@element-plus/icons-vue";
import type { Asset } from "@/types/asset-management";
import {
  canUseAssetAsWallpaper,
  performWallpaperAssetAction,
} from "@/utils/wallpaperAssets";

const props = defineProps<{ asset: Asset }>();
const busy = ref(false);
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
  <el-dropdown v-if="canUseAssetAsWallpaper(asset)" trigger="click" @click.stop>
    <el-button
      circle
      size="small"
      :loading="busy"
      :disabled="busy"
      aria-label="壁纸操作"
      @click.stop
    >
      <el-icon><Picture /></el-icon>
    </el-button>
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
</template>
