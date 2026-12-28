<script setup lang="ts">
import { computed, ref, watchEffect } from "vue";
import { correctedRelativeAssetRef } from "@shared/shared/agents/asset-refs";

const props = defineProps<{
  source: string;
  alt: string;
  resolve?: (source: string) => Promise<Blob | null>;
}>();

const url = ref("");
const loading = ref(false);
const hint = computed(() => correctedRelativeAssetRef(props.source));

watchEffect(async (onCleanup) => {
  const { resolve, source } = props;
  url.value = "";
  loading.value = !!resolve;
  if (!resolve) return;
  let disposed = false;
  let objectUrl: string | undefined;
  onCleanup(() => {
    disposed = true;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  });
  try {
    const blob = await resolve(source);
    if (disposed || !blob) return;
    objectUrl = URL.createObjectURL(blob);
    url.value = objectUrl;
  } finally {
    if (!disposed) loading.value = false;
  }
});
</script>

<template>
  <img v-if="url" class="md-image" :src="url" :alt="alt" @error="url = ''" />
  <span
    v-else-if="!loading"
    role="img"
    :aria-label="alt || source"
    :title="source"
    >{{ hint ? `试试 ${hint}` : alt || source }}</span
  >
</template>
