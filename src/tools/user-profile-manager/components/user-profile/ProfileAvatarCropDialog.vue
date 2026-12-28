<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<template>
  <BaseDialog
    :model-value="true"
    title="裁剪头像"
    width="520px"
    :before-close="() => !saving"
    @update:model-value="emit('close')"
  >
    <template #content>
      <p v-if="failure" role="alert">{{ failure }}</p>
      <div v-else-if="url" class="crop-editor">
        <div class="crop-preview">
          <img
            ref="image"
            :src="url"
            :alt="asset.handle || asset.name"
            @load="load"
            @error="failure = '图片无法读取，请选择其他素材'"
          />
          <div v-if="crop" class="crop-frame" :style="frameStyle" />
        </div>
        <div v-if="crop" class="crop-controls">
          <label
            >大小 <input v-model.number="size" type="range" min="20" max="100"
          /></label>
          <label
            >水平
            <input
              v-model.number="horizontal"
              type="range"
              min="0"
              max="100"
              :disabled="crop.width === dimensions.width"
          /></label>
          <label
            >垂直
            <input
              v-model.number="vertical"
              type="range"
              min="0"
              max="100"
              :disabled="crop.height === dimensions.height"
          /></label>
        </div>
      </div>
      <p v-else>正在读取图片…</p>
    </template>
    <template #footer>
      <el-button :disabled="saving" @click="emit('close')">取消</el-button>
      <el-button
        type="primary"
        :loading="saving"
        :disabled="!crop || !!failure"
        @click="accept"
        >用作头像</el-button
      >
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { readFile } from "@/platform/native/fs";
import type { Material } from "@/services/imageLibrary";
import type { ProfileAvatarCrop } from "@/shared/user-profiles/types";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { inferMimeTypeFromExtension } from "@/utils/fileTypeMetadata";

const props = defineProps<{
  asset: Material;
  initialCrop?: ProfileAvatarCrop;
  save: (blob: Blob, crop: ProfileAvatarCrop) => Promise<void>;
}>();
const emit = defineEmits<{ close: [] }>();
const errors = createModuleErrorHandler("ProfileAvatarCrop");
const image = ref<HTMLImageElement>();
const dimensions = ref({ width: 0, height: 0 });
const size = ref(100);
const horizontal = ref(50);
const vertical = ref(50);
const url = ref("");
const failure = ref("");
const saving = ref(false);
let disposed = false;

onMounted(async () => {
  try {
    const bytes = await readFile(props.asset.path);
    if (!disposed)
      url.value = URL.createObjectURL(
        new Blob([bytes], {
          type: inferMimeTypeFromExtension(props.asset.name),
        })
      );
  } catch (error) {
    failure.value = "图片无法读取，请选择其他素材";
    errors.handle(error, { showToUser: false });
  }
});
onScopeDispose(() => {
  disposed = true;
  if (url.value) URL.revokeObjectURL(url.value);
});

function load() {
  const width = image.value?.naturalWidth ?? 0;
  const height = image.value?.naturalHeight ?? 0;
  dimensions.value = { width, height };
  const initial = props.initialCrop;
  if (
    !initial ||
    initial.width !== initial.height ||
    initial.width > Math.min(width, height)
  )
    return;
  if (initial.x + initial.width > width || initial.y + initial.height > height)
    return;
  size.value = Math.max(20, (initial.width / Math.min(width, height)) * 100);
  horizontal.value =
    width === initial.width ? 50 : (initial.x / (width - initial.width)) * 100;
  vertical.value =
    height === initial.height
      ? 50
      : (initial.y / (height - initial.height)) * 100;
}

const crop = computed<ProfileAvatarCrop | undefined>(() => {
  const { width, height } = dimensions.value;
  if (!width || !height) return;
  const side = Math.max(
    1,
    Math.round((Math.min(width, height) * size.value) / 100)
  );
  return {
    x: Math.round(((width - side) * horizontal.value) / 100),
    y: Math.round(((height - side) * vertical.value) / 100),
    width: side,
    height: side,
  };
});
const frameStyle = computed(() => {
  const value = crop.value;
  if (!value) return;
  const { width, height } = dimensions.value;
  return {
    width: `${(value.width / width) * 100}%`,
    height: `${(value.height / height) * 100}%`,
    left: `${(value.x / width) * 100}%`,
    top: `${(value.y / height) * 100}%`,
  };
});

async function accept() {
  const source = image.value;
  const value = crop.value;
  if (!source || !value || saving.value) return;
  saving.value = true;
  try {
    const canvas = document.createElement("canvas");
    const side = Math.min(512, value.width);
    canvas.width = canvas.height = side;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("图像处理不可用");
    context.drawImage(
      source,
      value.x,
      value.y,
      value.width,
      value.height,
      0,
      0,
      side,
      side
    );
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) =>
          result ? resolve(result) : reject(new Error("头像导出失败")),
        "image/png"
      );
    });
    if (!disposed) await props.save(blob, value);
    if (!disposed) emit("close");
  } catch (error) {
    errors.error(error, "头像保存失败，请重试");
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.crop-editor {
  display: grid;
  justify-items: center;
  gap: 14px;
}
.crop-preview {
  position: relative;
  overflow: hidden;
  line-height: 0;
}
.crop-preview img {
  max-width: 100%;
  max-height: min(42vh, 340px);
}
.crop-frame {
  position: absolute;
  box-sizing: border-box;
  border: 2px solid var(--el-color-primary);
  box-shadow: 0 0 0 100vmax rgb(0 0 0 / 55%);
  pointer-events: none;
}
.crop-controls {
  display: grid;
  gap: 6px;
  width: min(100%, 360px);
}
.crop-controls label {
  display: grid;
  grid-template-columns: 3em minmax(0, 1fr);
  align-items: center;
}
</style>
