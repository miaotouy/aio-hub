<!-- Copyright 2026 miaotouy(Github@miaotouy) | SPDX-License-Identifier: Apache-2.0 -->
<template>
  <section class="file-workspace">
    <header class="options">
      <template v-if="batch.locked">
        <span class="binding"
          >{{ batch.sessionName }} · {{ batch.channel?.displayName }} ·
          {{ batch.channel?.modelId }}</span
        >
      </template>
      <template v-else>
        <el-select
          v-model="batch.presetId"
          aria-label="预设"
          placeholder="选择预设"
          class="preset"
        >
          <el-option
            v-for="p in store.presets"
            :key="p.id"
            :value="p.id"
            :label="p.name"
          />
        </el-select>
        <el-select
          v-model="batch.channelId"
          aria-label="翻译渠道"
          placeholder="选择一个渠道"
          class="channel"
          :disabled="!batch.channels.length"
        >
          <el-option
            v-for="ch in batch.channels"
            :key="ch.id"
            :value="ch.id"
            :label="channelLabel(ch)"
          />
        </el-select>
        <el-button
          :icon="SlidersHorizontal"
          title="管理预设"
          aria-label="管理预设"
          @click="emit('manage')"
        />
      </template>
      <div class="languages">
        <LanguageSelect
          v-model="batch.sourceLang"
          :custom-languages="store.settings.customLanguages"
          :disabled="batch.locked"
          @add-custom="store.addCustomLanguage"
        />
        <ArrowRight :size="16" />
        <LanguageSelect
          v-model="batch.targetLang"
          :include-auto="false"
          :custom-languages="store.settings.customLanguages"
          :disabled="batch.locked"
          @add-custom="store.addCustomLanguage"
        />
      </div>
      <el-button
        v-if="!batch.locked"
        :icon="Settings"
        aria-label="翻译设置"
        title="翻译设置"
        @click="emit('settings')"
      />
    </header>
    <div class="tools">
      <el-button
        v-if="!batch.locked"
        :icon="FilePlus2"
        :disabled="batch.busy"
        @click="pick"
        >添加文件</el-button
      >
      <el-button
        v-if="batch.rows.length"
        :icon="batch.locked ? ListRestart : Trash2"
        :disabled="batch.busy"
        @click="clear()"
        >{{ batch.locked ? "新建批次" : "清空" }}</el-button
      >
      <span v-if="!batch.locked" class="muted"
        >支持 {{ formats }} · 最多 50 份</span
      >
      <span class="summary" aria-live="polite"
        >共 {{ batch.rows.length }} 份 · 已保存 {{ batch.saved
        }}<template v-if="batch.running"> · 处理中 {{ active }}</template
        ><template v-if="batch.failed.length">
          · 失败 {{ batch.failed.length }}</template
        ><template v-if="batch.pending.length">
          · 待保存 {{ batch.pending.length }}</template
        ></span
      >
    </div>
    <div class="list">
      <div class="line heading">
        <span>源文件</span><span>大小</span><span>状态</span
        ><span>输出文件</span><span>操作</span>
      </div>
      <div v-if="!batch.rows.length" class="empty">
        <Files
          :size="34"
          :stroke-width="1.4"
        />拖放文件到这里，或点击「添加文件」
      </div>
      <div v-for="row in batch.rows" :key="row.id" class="line item">
        <div class="name" :title="row.path">
          <FileText :size="17" />
          <div>
            <strong>{{ row.name }}</strong
            ><small>{{ folder(row.path) }}</small>
          </div>
        </div>
        <span class="muted">{{ formatBytes(row.size, 1) }}</span>
        <div :class="['state', row.status]">
          {{ labels[row.status]
          }}<template v-if="row.status === 'translating' && row.total">
            {{ row.done }}/{{ row.total
            }}<el-progress
              :percentage="Math.floor((row.done * 100) / row.total)"
              :show-text="false"
              :stroke-width="4"
          /></template>
        </div>
        <div class="output" :title="row.output">
          {{ row.output.split(/[\\/]/).pop() || "—"
          }}<small v-if="row.status === 'saved'">{{
            folder(row.output)
          }}</small>
        </div>
        <div class="actions">
          <template v-if="row.status === 'saved'"
            ><el-button link type="primary" @click="view(row.output)"
              >打开</el-button
            ><el-button
              link
              :icon="FolderOpen"
              aria-label="在文件夹中显示"
              title="在文件夹中显示"
              @click="view(row.output, true)"
          /></template>
          <template v-else-if="row.status === 'pendingSave'"
            ><el-button
              link
              type="primary"
              :disabled="batch.busy || batch.planningError"
              @click="batch.resave(row)"
              >重新保存</el-button
            ><el-button link :disabled="batch.busy" @click="clear(row)"
              >放弃</el-button
            ></template
          >
          <template v-else-if="!batch.busy"
            ><el-button
              v-if="row.status === 'invalid'"
              link
              type="primary"
              @click="batch.recheck(row)"
              >重新检查</el-button
            ><el-button
              link
              :icon="X"
              aria-label="移除文件"
              title="移除文件"
              @click="batch.remove(row)"
          /></template>
        </div>
        <div v-if="row.error" class="error">{{ row.error }}</div>
      </div>
      <DropZone
        v-if="!batch.locked"
        overlay
        hide-content
        show-overlay-on-drag
        :disabled="batch.busy"
        multiple
        @drop="batch.add"
        @error="customMessage.warning"
      />
    </div>
    <div class="destination">
      <FolderOutput :size="17" /><span>保存到</span
      ><span class="path" :title="batch.directory">{{
        batch.directory || "各源文件所在目录"
      }}</span>
      <el-button :disabled="batch.busy" @click="chooseFolder"
        >更换目录</el-button
      ><el-button
        v-if="batch.directory"
        link
        :disabled="batch.busy"
        @click="batch.setDirectory('')"
        >恢复默认</el-button
      >
    </div>
    <footer>
      <div class="hint">
        <template v-if="batch.planningError"
          >输出路径不可用，请更换目录或<el-button
            link
            type="primary"
            @click="batch.setDirectory(batch.directory)"
            >重新检查</el-button
          ></template
        >
        <template v-else-if="batch.pending.length"
          >请先处理待保存的译文。关闭窗口或刷新会丢失这些译文。</template
        >
        <template v-else-if="!batch.channels.length && !batch.locked"
          >请在<el-button link type="primary" @click="emit('manage')"
            >管理预设</el-button
          >中添加翻译渠道。</template
        >
        <template v-else-if="batch.channel && !batch.available"
          >所选模型不可用，请{{
            batch.locked ? "新建批次并" : ""
          }}重新选择渠道。</template
        >
        <template
          v-else-if="
            batch.running || batch.waiting.length || batch.failed.length
          "
          >切换页面可继续翻译，关闭窗口或刷新会清空队列。</template
        >
        <template v-else>译文另存为新文件，重名时自动编号。</template>
      </div>
      <el-button
        v-if="batch.running"
        type="danger"
        :icon="Square"
        :disabled="batch.stopping"
        @click="batch.stop"
        >{{ batch.stopping ? "正在停止…" : "停止" }}</el-button
      >
      <template v-else>
        <el-button
          v-if="batch.failed.length"
          :disabled="disabled"
          :icon="RefreshCw"
          title="重新读取失败文件并请求翻译"
          @click="batch.run(true)"
          >重试失败 ({{ batch.failed.length }})</el-button
        >
        <el-button
          v-if="batch.waiting.length || !batch.locked"
          type="primary"
          :icon="Languages"
          :disabled="disabled || !batch.waiting.length"
          @click="batch.run()"
          >{{ batch.locked ? "继续未完成" : "开始翻译" }} ({{
            batch.waiting.length
          }})</el-button
        >
      </template>
    </footer>
  </section>
</template>
<script setup lang="ts">
import { computed } from "vue";
import { ElMessageBox } from "element-plus";
import {
  ArrowRight,
  FilePlus2,
  Files,
  FileText,
  FolderOpen,
  FolderOutput,
  Languages,
  ListRestart,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Square,
  Trash2,
  X,
} from "lucide-vue-next";
import { open } from "@/platform/native/dialog";
import {
  openPathWithDefaultApp,
  revealInFileManager,
} from "@/platform/modules/opener";
import { formatBytes } from "@/utils/fileUtils";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import DropZone from "@/components/common/DropZone.vue";
import LanguageSelect from "./LanguageSelect.vue";
import { useTranslatorBatch } from "../composables/useTranslatorBatch";
import { useTranslatorStore } from "../composables/useTranslatorStore";
import { fileExtensions } from "../services/batchFiles";
import type { BatchRow, BatchStatus } from "../core/fileQueue";
import type { TranslationChannel } from "../types";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
const emit = defineEmits<{ manage: []; settings: [] }>();
const store = useTranslatorStore();
const batch = useTranslatorBatch();
const errors = createModuleErrorHandler("tools/translator/file-panel");
const { enabledProfiles } = useLlmProfiles();
const formats = "TXT、Markdown、SRT、WebVTT";
const labels: Record<BatchStatus, string> = {
  waiting: "待翻译",
  reading: "读取中",
  invalid: "无法导入",
  translating: "翻译中",
  saving: "保存中",
  pendingSave: "待保存",
  saved: "已保存",
  failed: "失败",
  stopped: "已停止",
};
const active = computed(
  () =>
    batch.rows.filter((row) =>
      ["translating", "reading", "saving"].includes(row.status)
    ).length
);
const disabled = computed(
  () =>
    batch.busy ||
    !batch.available ||
    !!batch.pending.length ||
    batch.planningError
);
const folder = (path: string) =>
  path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
function channelLabel(channel: TranslationChannel) {
  const profile = enabledProfiles.value.find((p) => p.id === channel.profileId);
  return `${profile?.name ?? channel.displayName} · ${channel.modelId}`;
}
async function pick() {
  const paths = await errors.wrapAsync(
    () =>
      open({
        multiple: true,
        filters: [{ name: "翻译文件", extensions: fileExtensions }],
      }),
    { userMessage: "无法打开文件选择器" }
  );
  if (paths?.length) await batch.add(paths);
}
async function chooseFolder() {
  const dir = await errors.wrapAsync(
    () => open({ directory: true, multiple: false }),
    { userMessage: "无法选择目录" }
  );
  if (dir) await batch.setDirectory(dir);
}
async function view(path: string, reveal = false) {
  await errors.wrapAsync(
    () => (reveal ? revealInFileManager(path) : openPathWithDefaultApp(path)),
    { userMessage: "无法打开译文，请检查文件是否仍在原处" }
  );
}
async function clear(row?: BatchRow) {
  if (batch.pending.length) {
    try {
      await ElMessageBox.confirm(
        row
          ? `放弃「${row.name}」尚未保存的译文？`
          : "新建批次将清空尚未保存的译文，继续吗？",
        "放弃未保存的译文",
        {
          lockScroll: false,
          confirmButtonText: "放弃译文",
          cancelButtonText: "取消",
          type: "warning",
        }
      );
    } catch {
      return;
    }
  }
  if (row) batch.remove(row);
  else batch.reset();
}
</script>
<style scoped>
.file-workspace {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  color: var(--text-color);
  font-size: 13px;
}
.options,
.tools,
.destination,
footer,
.languages,
.actions,
.name,
.empty {
  display: flex;
  align-items: center;
  gap: 10px;
}
.options,
.tools,
.destination,
footer {
  padding: 10px 16px;
  flex-wrap: wrap;
}
.options,
footer {
  background: var(--sidebar-bg);
  backdrop-filter: blur(var(--ui-blur));
}
.options,
.tools,
.heading,
.item {
  border-bottom: var(--border-width) solid var(--border-color);
}
.destination,
footer {
  border-top: var(--border-width) solid var(--border-color);
}
.file-workspace :deep(.el-button + .el-button) {
  margin-left: 0;
}
.preset {
  width: 150px;
}
.channel {
  flex: 1 1 218px;
  max-width: 410px;
}
.binding {
  overflow-wrap: anywhere;
}
.languages {
  flex: 1 1 285px;
  max-width: 430px;
  margin-left: auto;
}
.languages :deep(.el-select) {
  min-width: 0;
  flex: 1;
}
.summary {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.muted,
.hint,
.heading,
.empty,
small {
  color: var(--text-color-secondary);
  font-size: 12px;
}
.list {
  position: relative;
  flex: 1;
  overflow: auto;
  min-height: 130px;
}
.line {
  display: grid;
  grid-template-columns:
    minmax(160px, 1.3fr) 84px 105px minmax(135px, 1fr)
    116px;
  gap: 6px 16px;
  align-items: center;
  padding: 12px 16px;
  min-width: 680px;
  box-sizing: border-box;
}
.heading {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--sidebar-bg);
  backdrop-filter: blur(var(--ui-blur));
  padding-block: 9px;
}
.item:hover {
  background: color-mix(in srgb, var(--primary-color) 5%, transparent);
}
.empty {
  flex-direction: column;
  justify-content: center;
  height: calc(100% - 42px);
  font-size: 13px;
}
.name > div,
.name,
.output,
.path,
strong,
small {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.name svg {
  flex-shrink: 0;
  color: var(--primary-color);
}
strong,
small {
  display: block;
}
strong {
  font-weight: 500;
}
small {
  margin-top: 3px;
}
.error {
  grid-column: 1/-1;
  overflow-wrap: anywhere;
  font-size: 12px;
}
.error,
.failed,
.invalid {
  color: color-mix(in srgb, var(--el-color-danger) 75%, var(--text-color));
}
.saved {
  color: color-mix(in srgb, var(--el-color-success) 64%, var(--text-color));
}
.pendingSave {
  color: color-mix(in srgb, var(--el-color-warning) 66%, var(--text-color));
}
.translating,
.saving {
  color: var(--primary-color);
}
.state :deep(.el-progress) {
  margin-top: 6px;
}
.path {
  flex: 1;
}
.hint {
  flex: 1 1 210px;
  line-height: 1.6;
}
</style>
