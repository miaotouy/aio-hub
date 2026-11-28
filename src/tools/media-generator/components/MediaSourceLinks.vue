<!-- Copyright 2026 miaotouy(Github@miaotouy)
     SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { ExternalLink } from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { openExternalUrl } from "@/platform/modules/opener";
import { customMessage } from "@/utils/customMessage";
import {
  isRemoteMediaUrl,
  type MediaAssetRetry,
} from "@/shared/runtime/media-generation";

const props = defineProps<{ source: MediaAssetRetry }>();
const visible = ref(false);
const urls = computed(() => [
  ...new Set(
    [...props.source.images, ...props.source.videos, ...props.source.audios]
      .map((item) => item.url)
      .filter(isRemoteMediaUrl)
  ),
]);

async function openSource(url: string) {
  try {
    await openExternalUrl(url);
  } catch {
    customMessage.error("打开地址失败，可以复制地址到浏览器打开");
  }
}
</script>

<template>
  <el-button
    v-if="urls.length"
    link
    type="primary"
    @click.stop="visible = true"
  >
    原始地址
  </el-button>
  <BaseDialog
    v-if="urls.length"
    v-model="visible"
    title="原始媒体地址"
    max-width="640px"
    max-height="80vh"
  >
    <ul class="source-list">
      <li v-for="url in urls" :key="url">
        <div class="source-row">
          <span class="source-url">{{ url }}</span>
          <el-button :icon="ExternalLink" size="small" @click="openSource(url)">
            在浏览器打开
          </el-button>
        </div>
      </li>
    </ul>
  </BaseDialog>
</template>

<style scoped>
.source-list {
  display: grid;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.source-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px;
  border: var(--border-width) solid var(--el-border-color);
  border-radius: 8px;
}

.source-url {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  user-select: text;
  color: var(--el-text-color-primary);
}
</style>
