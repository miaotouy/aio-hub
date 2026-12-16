<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { ChevronDown, ChevronRight, Workflow } from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { assetManagerEngine as assets } from "@/composables/useAssetManager";
import type { Asset } from "@/types/asset-management";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { query } from "../../comfyui/comfyClient";
import { workflowImage } from "../composables/workflowImages";

const props = defineProps<{ asset: Asset }>();
const emit = defineEmits<{ close: [] }>();
const router = useRouter();
const errors = createModuleErrorHandler("media-generator/workflow-picker");
const loading = ref(false);
const failed = ref(false);
const sending = ref(false);
const expanded = ref<string>();
interface TargetApp {
  appId: string;
  name: string;
  fields: { index: number; label: string }[];
}
const apps = ref<TargetApp[]>([]);

async function load() {
  loading.value = true;
  failed.value = false;
  try {
    const library = await query("library", {});
    apps.value = library.flatMap(({ appId, name, inputs }) => {
      // 字段位置与运行表单一致，包括排在图片之前的其他参数。
      const fields = inputs.flatMap(({ kind, label }, index) =>
        kind === "image" ? [{ index, label }] : []
      );
      return fields.length ? [{ appId, name, fields }] : [];
    });
  } catch (error) {
    failed.value = true;
    errors.handle(error, { showToUser: false });
  } finally {
    loading.value = false;
  }
}
onMounted(load);

function choose({ appId, fields }: TargetApp) {
  if (fields.length === 1) return send(appId, fields[0].index);
  expanded.value = expanded.value === appId ? undefined : appId;
}

async function send(appId: string, index: number) {
  if (sending.value) return;
  sending.value = true;
  try {
    const url = await assets.getAssetUrl(props.asset, true);
    if (!url) throw new Error("无法加载图片预览");
    await workflowImage.send(router, {
      appId,
      index,
      assetId: props.asset.id,
      url,
    });
    emit("close");
  } catch (error) {
    errors.error(error, "发送图片失败，请重试");
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <BaseDialog
    :model-value="true"
    title="发送到工作流应用"
    width="460px"
    :loading="loading || sending"
    @close="emit('close')"
  >
    <div class="apps">
      <div v-if="failed" role="alert">
        加载工作流应用失败
        <el-button link type="primary" @click="load">重试</el-button>
      </div>
      <p v-else-if="!loading && !apps.length">
        请先在 ComfyUI 中收藏带图片输入的应用。
      </p>
      <div v-for="app in apps" :key="app.appId">
        <button
          type="button"
          class="choice"
          :aria-expanded="
            app.fields.length > 1 ? expanded === app.appId : undefined
          "
          @click="choose(app)"
        >
          <Workflow :size="16" />
          <span>{{ app.name }}</span>
          <small>{{
            app.fields.length === 1
              ? app.fields[0].label
              : `${app.fields.length} 个图片输入`
          }}</small>
          <ChevronDown v-if="expanded === app.appId" :size="16" />
          <ChevronRight v-else :size="16" />
        </button>
        <div v-if="expanded === app.appId" class="fields">
          <button
            v-for="(field, i) in app.fields"
            :key="field.index"
            type="button"
            class="choice"
            @click="send(app.appId, field.index)"
          >
            <small>{{ i + 1 }}</small
            >{{ field.label }}
          </button>
        </div>
      </div>
    </div>
  </BaseDialog>
</template>

<style scoped>
.apps {
  min-height: 72px;
  max-height: 55vh;
  overflow-y: auto;
}
.choice {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--el-text-color-primary);
  font: inherit;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.choice:hover,
.choice[aria-expanded="true"] {
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
.choice span {
  flex: 1;
}
.choice small {
  max-width: 45%;
  color: var(--el-text-color-secondary);
}
.fields {
  padding-left: 26px;
}
</style>
