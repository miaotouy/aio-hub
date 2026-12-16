<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, defineAsyncComponent, ref, toRef } from "vue";
import { useFileDrop } from "@/composables/useFileDrop";
import {
  ArrowDown,
  DocumentAdd,
  Download,
  Notebook,
  Upload,
} from "@element-plus/icons-vue";
import { readText } from "@/platform/native/clipboard";
import { open } from "@/platform/native/dialog";
import { readFile } from "@/platform/native/fs";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useAgentStore } from "../../stores/agentStore";
import {
  ImportAgentDialog,
  useAgentImport,
} from "../../composables/useAgentImport";
import {
  convertVcpChatScanItemsToImportBundle,
  scanVcpChatAgents,
  type VcpChatAgentScanItem,
  type VcpChatAgentScanResult,
} from "../../services/vcpChatAgentImportService";

const props = withDefaults(
  defineProps<{
    label?: string;
    showArrow?: boolean;
    dropTarget?: HTMLElement;
    dropDisabled?: boolean;
  }>(),
  { label: "更多" }
);

const ExportAgentDialog = defineAsyncComponent(
  () => import("./ExportAgentDialog.vue")
);
const VcpChatAgentImportDialog = defineAsyncComponent(
  () => import("./VcpChatAgentImportDialog.vue")
);
const WorldbookManagerDialog = defineAsyncComponent(
  () =>
    import("@/tools/st-worldbook-manager/components/WorldbookManagerDialog.vue")
);

const agentStore = useAgentStore();
const errorHandler = createModuleErrorHandler("agent-manager/transfer");
const exportDialogVisible = ref(false);
const exportInitialSelection = ref<string[]>([]);
const {
  importLoading,
  importPreflightResult,
  importFiles,
  closeImport,
  confirmImport,
} = useAgentImport();
const vcpChatImportDialogVisible = ref(false);
const vcpChatScanResult = ref<VcpChatAgentScanResult | null>(null);
const worldbookManagerVisible = ref(false);

function openExport(agentIds: string[] = []) {
  exportInitialSelection.value = agentIds;
  exportDialogVisible.value = true;
}

const importExtensions = ["zip", "json", "yaml", "yml", "png"];
const { isDraggingOver } = useFileDrop({
  element: toRef(props, "dropTarget"),
  disabled: computed(
    () =>
      props.dropDisabled ||
      importLoading.value ||
      !!importPreflightResult.value ||
      exportDialogVisible.value ||
      vcpChatImportDialogVisible.value ||
      worldbookManagerVisible.value
  ),
  fileOnly: true,
  multiple: true,
  accept: importExtensions.map((ext) => `.${ext}`),
  onDrop: importPaths,
  onFiles: importFiles,
});

async function importPaths(paths: string[]) {
  const files: File[] = [];
  for (const path of paths) {
    const content = await readFile(path);
    files.push(new File([content], path.split(/[/\\]/).pop() || "agent"));
  }
  await importFiles(files);
}

async function pickFiles(roleCard = false) {
  try {
    const selected = await open({
      title: roleCard ? "导入酒馆角色卡" : "导入智能体",
      multiple: true,
      filters: [
        {
          name: roleCard ? "酒馆角色卡" : "智能体配置",
          extensions: roleCard ? ["json", "png"] : importExtensions,
        },
      ],
    });
    if (!selected) return;
    await importPaths(Array.isArray(selected) ? selected : [selected]);
  } catch (error) {
    errorHandler.error(error, "读取导入文件失败");
  }
}

async function importFromClipboard() {
  try {
    const text = await readText();
    const trimmed = text.trim();
    if (!trimmed) {
      customMessage.warning("剪贴板内容为空");
      return;
    }
    const ext =
      trimmed.startsWith("{") && trimmed.endsWith("}") ? "json" : "yaml";
    await importFiles([new File([text], `from-clipboard.agent.${ext}`)]);
  } catch (error) {
    errorHandler.error(error, "读取剪贴板失败");
  }
}

async function importFromVcpChat() {
  if (importLoading.value) return;
  importLoading.value = true;
  try {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "选择 VCPChat 根目录",
    });
    if (!selected || Array.isArray(selected)) return;
    vcpChatScanResult.value = await scanVcpChatAgents(selected);
    vcpChatImportDialogVisible.value = true;
    if (vcpChatScanResult.value.items.length === 0) {
      customMessage.warning("未扫描到 VCPChat Agent 配置");
    }
  } catch (error) {
    errorHandler.error(error, "扫描 VCPChat Agent 失败");
  } finally {
    importLoading.value = false;
  }
}

function closeVcpChatImport() {
  vcpChatImportDialogVisible.value = false;
  vcpChatScanResult.value = null;
}

async function importVcpChatItems(items: VcpChatAgentScanItem[]) {
  if (importLoading.value) return;
  if (items.length === 0) {
    customMessage.warning("请先选择要导入的 VCPChat Agent");
    return;
  }
  importLoading.value = true;
  try {
    const bundle = await convertVcpChatScanItemsToImportBundle(items);
    importPreflightResult.value =
      await agentStore.preflightParsedAgentImportBundle(bundle);
    closeVcpChatImport();
  } catch (error) {
    errorHandler.error(error, "转换 VCPChat Agent 失败");
  } finally {
    importLoading.value = false;
  }
}

defineExpose({ openExport });
</script>

<template>
  <Teleport v-if="isDraggingOver && dropTarget" :to="dropTarget">
    <div class="agent-import-overlay">
      <div class="agent-import-hint">
        <el-icon :size="32"><Download /></el-icon>
        <span>松开以导入智能体</span>
      </div>
    </div>
  </Teleport>
  <el-dropdown trigger="click">
    <el-button :type="showArrow ? 'default' : 'info'">
      {{ label }}
      <el-icon v-if="showArrow" class="el-icon--right"><ArrowDown /></el-icon>
    </el-button>
    <template #dropdown>
      <el-dropdown-menu>
        <el-dropdown-item :disabled="importLoading" @click="pickFiles()">
          <el-icon><Download /></el-icon>
          导入智能体…
        </el-dropdown-item>
        <el-dropdown-item :disabled="importLoading" @click="importFromVcpChat">
          <el-icon><Download /></el-icon>
          从 VCPChat 导入…
        </el-dropdown-item>
        <el-dropdown-item :disabled="importLoading" @click="pickFiles(true)">
          <el-icon><Download /></el-icon>
          导入酒馆角色卡…
        </el-dropdown-item>
        <el-dropdown-item
          :disabled="importLoading"
          @click="importFromClipboard"
        >
          <el-icon><DocumentAdd /></el-icon>
          从剪贴板导入
        </el-dropdown-item>
        <el-dropdown-item divided @click="openExport()">
          <el-icon><Upload /></el-icon>
          批量导出智能体…
        </el-dropdown-item>
        <el-dropdown-item divided @click="worldbookManagerVisible = true">
          <el-icon><Notebook /></el-icon>
          世界书库…
        </el-dropdown-item>
      </el-dropdown-menu>
    </template>
  </el-dropdown>

  <ExportAgentDialog
    v-if="exportDialogVisible"
    v-model:visible="exportDialogVisible"
    :initial-selection="exportInitialSelection"
    @export="agentStore.exportAgents"
  />
  <ImportAgentDialog
    v-if="importPreflightResult"
    visible
    :preflight-result="importPreflightResult"
    :loading="importLoading"
    @confirm="confirmImport"
    @update:visible="closeImport"
  />
  <VcpChatAgentImportDialog
    v-if="vcpChatImportDialogVisible"
    v-model:visible="vcpChatImportDialogVisible"
    :scan-result="vcpChatScanResult"
    :loading="importLoading"
    @import="importVcpChatItems"
    @reselect="importFromVcpChat"
    @cancel="closeVcpChatImport"
  />
  <WorldbookManagerDialog
    v-if="worldbookManagerVisible"
    v-model:visible="worldbookManagerVisible"
  />
</template>

<style scoped>
.agent-import-overlay {
  position: absolute;
  inset: 4px;
  z-index: 100;
  pointer-events: none;
  display: grid;
  place-items: center;
  color: var(--el-color-primary);
  border: 2px dashed currentColor;
  border-radius: 8px;
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
  backdrop-filter: blur(var(--ui-blur));
}

.agent-import-hint {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 16px 20px;
  font-weight: 600;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--floating-container-bg);
}
</style>
