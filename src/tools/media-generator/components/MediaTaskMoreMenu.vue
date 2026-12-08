<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import type { Asset } from "@/types/asset-management";
import type { MediaTask } from "../types";
import MediaResultMoreMenu from "./MediaResultMoreMenu.vue";

const props = defineProps<{ task: MediaTask }>();
const emit = defineEmits<{ download: []; "open-directory": [] }>();
const assets = computed(() =>
  props.task.resultAssets?.length
    ? props.task.resultAssets
    : props.task.resultAsset
      ? [props.task.resultAsset]
      : []
);
const references = computed<Asset[]>(() => {
  const attachments = props.task.input.params?.inputAttachments;
  return Array.isArray(attachments) ? attachments : [];
});
</script>

<template>
  <MediaResultMoreMenu
    :assets="assets"
    :prompt="task.input.prompt"
    :references="references"
    @download="emit('download')"
    @open-directory="emit('open-directory')"
  />
</template>
