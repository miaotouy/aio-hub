<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import {
  AppWindow,
  Globe,
  Monitor,
  Network,
  Server,
  Settings2,
  Workflow,
} from "lucide-vue-next";
import { invoke } from "@/platform/native/core";
import { customMessage } from "@/utils/customMessage";
import { openUrl } from "@/platform/native/opener";
import type { ComfyConnection } from "@/shared/runtime/comfyui";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { openWorkflowApps } from "../media-generator/composables/workflowImages";
import ComfyConnectionDialog from "./ComfyConnectionDialog.vue";
import {
  connections,
  loadConnections,
  connectionSaved,
  connectionRemoved,
  openComfyEditor,
} from "./comfyConnections";

const router = useRouter();
const errors = createModuleErrorHandler("comfyui/launcher");
const managing = ref(false);
const selected = ref<ComfyConnection>();
const loading = ref(false);
const failed = ref(false);
const kinds = {
  local: { icon: Monitor, label: "本机" },
  lan: { icon: Network, label: "局域网" },
  remote: { icon: Server, label: "远程自建" },
  cloud: { icon: Server, label: "租用实例" },
};

async function refresh() {
  loading.value = true;
  failed.value = false;
  try {
    await loadConnections();
  } catch (error) {
    failed.value = true;
    errors.handle(error, { showToUser: false });
  } finally {
    loading.value = false;
  }
}
onMounted(refresh);

function manage(connection?: ComfyConnection) {
  selected.value = connection;
  managing.value = true;
}
function showApps() {
  void openWorkflowApps(router).catch((error) =>
    errors.error(error, "打开工作流应用失败，请重试")
  );
}
async function enablePublish(c: ComfyConnection) {
  if (!c.editorUrl) return;
  try {
    await invoke<void>("enable_comfy_publish", {
      connectionId: c.connectionId,
      url: c.editorUrl,
      apiBaseUrl: c.apiBaseUrl,
    });
  } catch (error) {
    errors.handle(error, { showToUser: false });
    customMessage.warning(
      "请先打开此连接的编辑器，等待画布加载完成后重试。若页面不兼容，可从工作流应用导入文件。"
    );
  }
}
function openBrowser(url: string) {
  void openUrl(url).catch((error) =>
    errors.error(error, "打开浏览器失败，请检查编辑器网址")
  );
}
</script>

<template>
  <section class="editors">
    <header>
      <AppWindow :size="18" />
      <h2>ComfyUI 编辑器</h2>
      <el-button
        :icon="Settings2"
        :disabled="loading || failed"
        @click="manage()"
        >管理连接</el-button
      >
      <el-button :icon="Workflow" @click="showApps">工作流应用</el-button>
    </header>
    <div v-loading="loading" class="list">
      <div v-if="failed" role="alert">
        读取连接失败
        <el-button link type="primary" @click="refresh">重试</el-button>
      </div>
      <p v-else-if="!loading && !connections.length">
        在「管理连接」中添加本机端口或远程编辑器网址。
      </p>
      <article v-for="c in connections" :key="c.connectionId">
        <component :is="kinds[c.kind].icon" :size="20" aria-hidden="true" />
        <div class="details">
          <strong>{{ c.name }}</strong>
          <span
            >{{ kinds[c.kind].label }}{{ c.editorUrl ? "" : " · 仅 API" }}</span
          >
          <div :title="c.editorUrl ?? c.apiBaseUrl">
            {{ c.editorUrl ?? c.apiBaseUrl }}
          </div>
        </div>
        <div class="actions">
          <template v-if="c.editorUrl">
            <el-button
              text
              :icon="Globe"
              title="在浏览器中打开"
              :aria-label="`在浏览器中打开${c.name}`"
              @click="openBrowser(c.editorUrl)"
            />
            <el-button
              text
              title="在当前编辑页发布应用、选图和收录本页提交的图片输出，刷新后需重新启用"
              @click="enablePublish(c)"
              >启用 AIO 工具栏</el-button
            >
            <el-button
              type="primary"
              plain
              :icon="AppWindow"
              @click="openComfyEditor(c)"
              >打开编辑器</el-button
            >
          </template>
          <el-button v-else :icon="Settings2" @click="manage(c)"
            >配置编辑器</el-button
          >
        </div>
      </article>
    </div>
    <ComfyConnectionDialog
      v-model="managing"
      :connections="connections"
      :selected="selected"
      @saved="connectionSaved"
      @removed="connectionRemoved"
    />
  </section>
</template>

<style scoped>
.editors {
  display: flex;
  flex-direction: column;
  height: 100%;
  color: var(--text-color);
  font-size: 14px;
}
header,
article,
.actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
header,
article {
  flex-wrap: wrap;
  padding: 12px 18px;
  border-bottom: 1px solid var(--border-color);
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
h2 {
  margin: 0 auto 0 0;
  font-size: 16px;
}
.el-button + .el-button {
  margin-left: 0;
}
.list {
  flex: 1;
  overflow: auto;
}
p,
[role="alert"] {
  margin: 18px;
}
article {
  gap: 14px;
  padding-block: 16px;
}
article > svg {
  color: var(--el-color-primary);
}
.details {
  flex: 1 1 200px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.details span,
.details div,
p {
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.details span {
  margin-left: 10px;
}
.details div {
  margin-top: 5px;
}
.actions {
  margin-left: auto;
}
</style>
