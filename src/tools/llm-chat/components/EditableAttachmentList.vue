<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts">
import AttachmentOrderActions from "./AttachmentOrderActions.vue";
import AttachmentSortHandle from "./AttachmentSortHandle.vue";
import { VueDraggableNext } from "vue-draggable-next";
import type { Asset } from "@/types/asset-management";
import AttachmentCard from "./AttachmentCard.vue";

defineProps<{
  sorting: boolean;
  attachments: Asset[];
  size: "small" | "medium";
  getWillUseTranscription: (asset: Asset) => boolean;
  insertPlaceholderHandler?: (asset: Asset) => void;
}>();
const emit = defineEmits<{
  reorder: [assets: Asset[]];
  sort: [];
  remove: [asset: Asset];
  "preview-document": [asset: Asset];
}>();
</script>

<template>
  <VueDraggableNext
    :model-value="attachments"
    draggable=".file-item"
    handle=".sort-handle"
    :force-fallback="true"
    :fallback-on-body="true"
    :animation="150"
    @update:model-value="emit('reorder', $event)"
  >
    <div
      v-for="(asset, index) in attachments"
      :key="asset.id"
      class="file-item"
    >
      <div :inert="sorting">
        <AttachmentCard
          :asset="asset"
          :all-assets="attachments"
          :size="size"
          :will-use-transcription="getWillUseTranscription(asset)"
          :insert-placeholder-handler="insertPlaceholderHandler"
          @remove="emit('remove', $event)"
          @preview-document="emit('preview-document', $event)"
        >
          <template #order-actions>
            <AttachmentOrderActions
              :items="attachments"
              :index="index"
              @reorder="emit('reorder', $event)"
              @sort="emit('sort')"
            />
          </template>
        </AttachmentCard>
      </div>
      <AttachmentSortHandle v-if="sorting" :index="index" />
    </div>
    <slot />
  </VueDraggableNext>
</template>

<style scoped>
.file-item {
  position: relative;
  flex: none;
}
</style>
