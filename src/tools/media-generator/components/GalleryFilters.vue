<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import type { GalleryModule, GalleryView } from "@/types/asset-management";
import { sourceNames } from "../composables/useGalleryAsset";
const view = defineModel<GalleryView>("view", { required: true });
const source = defineModel<GalleryModule | "all">("source", { required: true });
defineProps<{ compact?: boolean }>();
</script>
<template>
  <el-radio-group
    v-model="view"
    aria-label="选片状态"
    :size="compact ? 'small' : 'default'"
  >
    <el-radio-button value="active">总览</el-radio-button>
    <el-radio-button value="favorites">收藏</el-radio-button>
    <el-radio-button value="discarded">弃用</el-radio-button>
  </el-radio-group>
  <el-select
    v-model="source"
    aria-label="生成来源"
    :size="compact ? 'small' : 'default'"
    :style="{ width: compact ? '100%' : '124px' }"
  >
    <el-option label="全部来源" value="all" />
    <el-option
      v-for="(name, key) in sourceNames"
      :key="key"
      :label="name"
      :value="key"
    />
  </el-select>
</template>
