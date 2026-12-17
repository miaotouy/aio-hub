<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { invoke } from "@/platform/native/core";
import { listen } from "@/platform/native/events";
import type {
  ComfyConnection,
  ComfyImageRequest,
} from "@/shared/runtime/comfyui";
import type { Asset } from "@/types/asset-management";
import BaseDialog from "@/components/common/BaseDialog.vue";
import WallpaperAssetPicker from "@/components/common/WallpaperAssetPicker.vue";
import { assetManagerEngine } from "@/composables/useAssetManager";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
import { execute, query } from "./comfyClient";

const errors = createModuleErrorHandler("comfyui/editor-image");
const request = shallowRef<ComfyImageRequest>();
const connection = shallowRef<ComfyConnection>();
const image = shallowRef<Asset>();
const preview = ref("");
const sending = ref(false);

function reply(source: ComfyImageRequest, filename: string | null) {
  return invoke<boolean>("comfy_editor_image", { ...source, filename });
}
function release(source: ComfyImageRequest) {
  void reply(source, "").catch((error) =>
    errors.handle(error, { showToUser: false })
  );
}
function close() {
  if (sending.value) return;
  if (request.value) release(request.value);
  request.value = undefined;
  connection.value = undefined;
  image.value = undefined;
  preview.value = "";
}
async function receive(source: ComfyImageRequest) {
  if (request.value) {
    if (request.value.requestId !== source.requestId) release(source);
    customMessage.warning("请先完成当前选图，再向其他编辑器发送图片");
    return;
  }
  request.value = source;
  try {
    const targets = await query("connections", {});
    if (request.value !== source) return;
    const target = targets.find(
      (c) =>
        c.connectionId === source.connectionId &&
        c.editorUrl === source.editorUrl
    );
    if (!target)
      throw new Error("编辑器地址已变更，请从当前连接重新打开编辑器");
    connection.value = target;
  } catch (error) {
    close();
    errors.error(
      error,
      error instanceof Error ? error.message : "读取编辑器连接失败，请重新选图"
    );
  }
}
function pick(asset: Asset) {
  image.value = asset;
  if (connection.value?.kind === "local") {
    void send();
    return;
  }
  void assetManagerEngine
    .getAssetUrl(asset, true)
    .then((url) => {
      if (image.value === asset) preview.value = url;
    })
    .catch((error) => errors.handle(error, { showToUser: false }));
}
async function send() {
  const source = request.value;
  const target = connection.value;
  if (sending.value || !source || !target || !image.value) return;
  const assetId = image.value.id;
  sending.value = true;
  let filename: string | undefined;
  try {
    if (!(await reply(source, null)))
      throw new Error("编辑页或图片节点已变更，请回到画布重新选图");
    filename = await execute("uploadEditorImage", {
      connectionId: source.connectionId,
      editorUrl: source.editorUrl,
      confirmedApiBaseUrl: target.apiBaseUrl,
      assetId,
    });
    if (!(await reply(source, filename))) throw new Error("原节点已变更");
    request.value = undefined;
    customMessage.success(`已将图片填入「${target.name}」的加载图像节点`);
  } catch (error) {
    errors.handle(error, { showToUser: false });
    customMessage.error(
      filename
        ? `图片已上传，未能填入原节点。请在「${target.name}」中选择 ${filename}`
        : error instanceof Error
          ? error.message
          : "发送失败，请检查编辑器和连接后重试"
    );
  } finally {
    sending.value = false;
    close();
  }
}
let disposed = false;
let off: (() => void) | undefined;
onMounted(async () => {
  try {
    off = await listen<ComfyImageRequest>("comfyui:pick-image", ({ payload }) =>
      receive(payload)
    );
    if (disposed) off();
  } catch (error) {
    errors.handle(error, { showToUser: false });
  }
});
onBeforeUnmount(() => {
  disposed = true;
  off?.();
  close();
});
</script>

<template>
  <WallpaperAssetPicker
    v-if="connection && !image"
    :model-value="true"
    mode="pick"
    :title="`从资产库选图 · ${connection.name}`"
    @pick="pick"
    @update:model-value="!image && close()"
  />
  <BaseDialog
    :model-value="!!image && connection?.kind !== 'local'"
    title="发送图片到远程编辑器"
    width="510px"
    :before-close="() => !sending"
    @update:model-value="close"
  >
    <div v-if="connection && image" class="transfer">
      <div class="file">
        <img v-if="preview" :src="preview" alt="" />
        <strong>{{ image.name }}</strong>
      </div>
      <dl>
        <dt>编辑器</dt>
        <dd>{{ connection.name }}<br />{{ connection.editorUrl }}</dd>
        <dt>上传地址</dt>
        <dd>{{ connection.apiBaseUrl }}/upload/image</dd>
      </dl>
      <span
        >服务端将保留这张图片的副本，可能产生存储或流量费用。填入节点后，由你在画布中手动运行。</span
      >
    </div>
    <template #footer>
      <el-button :disabled="sending" @click="close">取消</el-button>
      <el-button type="primary" :loading="sending" @click="send"
        >确认上传 1 张图片</el-button
      >
    </template>
  </BaseDialog>
</template>

<style scoped>
.transfer {
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.file {
  display: flex;
  align-items: center;
  gap: 12px;
}
img {
  width: 88px;
  height: 72px;
  object-fit: contain;
  border-radius: 5px;
}
dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px 16px;
}
dd {
  margin: 0;
}
dt,
span {
  color: var(--el-text-color-secondary);
}
</style>
