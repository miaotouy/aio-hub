<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { showOpenDirectory, showOpenFile } from "@/platform";
import { backendToolsClient } from "@/services/backend-tools-client";
import { scriptEngines, shellKinds } from "@/shared/runtime/process-settings";
import type { ToolSettingsSnapshot } from "@/shared/runtime/tool-settings";
import type { ToolArguments } from "@/shared/runtime/tools";
import { customMessage } from "@/utils/customMessage";

const busy = ref(false);
const error = ref("");
const base = ref<ToolSettingsSnapshot>();
const fields = ref<Record<string, string>>({});
const extraPath = ref("");
const tested = ref<{
  executable: string;
  shell: string;
  cwd: string;
  version: string;
  ripgrep: string | null;
}>();
const names = [
  "defaultShell",
  "shellPath",
  "defaultCwd",
  ...Object.values(scriptEngines).map((engine) => engine.field),
];
const failure = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

async function action(work: () => Promise<void>) {
  busy.value = true;
  error.value = "";
  try {
    await work();
  } catch (cause) {
    error.value = failure(cause);
  } finally {
    busy.value = false;
  }
}
onMounted(load);
async function load() {
  tested.value = undefined;
  base.value = undefined;
  await action(async () => {
    const snapshot = await backendToolsClient.getToolSettings("process");
    fields.value = Object.fromEntries(
      names.map((name) => [
        name,
        String(
          snapshot.settings[name] || (name === "defaultShell" ? "auto" : "")
        ),
      ])
    );
    extraPath.value = (
      Array.isArray(snapshot.settings.extraPath)
        ? snapshot.settings.extraPath
        : []
    ).join("\n");
    base.value = snapshot;
  });
}
async function choose(key: string, directory = false) {
  await action(async () => {
    const selected = await (directory ? showOpenDirectory() : showOpenFile());
    if (typeof selected === "string") fields.value[key] = selected;
  });
}
async function addPath() {
  await action(async () => {
    const dir = await showOpenDirectory();
    if (typeof dir !== "string" || !dir) return;
    const paths = extraPath.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    extraPath.value = [...new Set([...paths, dir])].join("\n");
  });
}
async function save(test = false) {
  if (!base.value) return;
  tested.value = undefined;
  await action(async () => {
    const { revision, schemaRevision } = base.value!;
    const settings: ToolArguments = {
      ...Object.fromEntries(
        names.map((name) => [
          name,
          name === "defaultShell" && fields.value[name] === "auto"
            ? ""
            : fields.value[name].trim(),
        ])
      ),
      extraPath: extraPath.value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    };
    base.value = await backendToolsClient.saveToolSettings({
      toolId: "process",
      expectedRevision: revision,
      schemaRevision,
      settings,
    });
    if (test)
      tested.value = await backendToolsClient.query(
        "process",
        "test_environment",
        {}
      );
    else customMessage.success("已保存执行环境");
  });
}
watch(
  [fields, extraPath],
  () => {
    tested.value = undefined;
  },
  { deep: true }
);
</script>

<template>
  <div
    class="process-settings"
    v-loading="busy"
    element-loading-text="正在处理"
  >
    <el-form v-if="base" :disabled="busy" label-position="top" @submit.prevent>
      <div class="field-grid">
        <el-form-item label="默认 Shell">
          <el-select v-model="fields.defaultShell">
            <el-option label="自动（平台默认）" value="auto" />
            <el-option
              v-for="shell in shellKinds"
              :key="shell"
              :label="shell"
              :value="shell"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="Shell 可执行文件">
          <el-input
            v-model="fields.shellPath"
            placeholder="留空从 PATH 查找"
          >
            <template #append
              ><el-button @click="choose('shellPath')"
                >选择文件</el-button
              ></template
            >
          </el-input>
        </el-form-item>
        <el-form-item label="默认工作目录">
          <el-input
            v-model="fields.defaultCwd"
            placeholder="留空，使用应用任务工作目录"
          >
            <template #append
              ><el-button @click="choose('defaultCwd', true)"
                >选择目录</el-button
              ></template
            >
          </el-input>
        </el-form-item>
        <el-form-item label="追加 PATH 目录">
          <el-input
            v-model="extraPath"
            type="textarea"
            :rows="2"
            placeholder="每行一个绝对路径，例如 rg 所在的目录"
          />
          <el-button link type="primary" @click="addPath">添加目录</el-button>
        </el-form-item>
      </div>
      <h4 class="engine-title">脚本引擎</h4>
      <div class="field-grid">
        <el-form-item
          v-for="engine in scriptEngines"
          :key="engine.field"
          :label="engine.label"
        >
          <el-input
            v-model="fields[engine.field]"
            placeholder="程序名或路径，留空自动检测"
          >
            <template #append
              ><el-button @click="choose(engine.field)"
                >选择文件</el-button
              ></template
            >
          </el-input>
        </el-form-item>
      </div>
      <div class="process-actions">
        <el-button @click="save(true)">保存并测试环境</el-button>
        <el-button type="primary" @click="save()">保存</el-button>
      </div>
    </el-form>
    <el-alert
      v-if="error"
      :title="error"
      type="error"
      :closable="false"
      show-icon
    />
    <el-button v-if="!base && error" @click="load">重新加载</el-button>
    <dl v-if="tested" class="probe-result">
      <dt>解释器</dt>
      <dd>{{ tested.executable }}</dd>
      <dt>版本</dt>
      <dd>{{ tested.version }}</dd>
      <dt>工作目录</dt>
      <dd>{{ tested.cwd }}</dd>
      <dt>ripgrep (rg)</dt>
      <dd>{{ tested.ripgrep || "未找到，请追加 rg 所在目录后重新测试" }}</dd>
    </dl>
  </div>
</template>

<style scoped>
.process-settings {
  min-height: 64px;
}
.engine-title {
  margin: 16px 0 12px;
  padding-top: 16px;
  border-top: var(--border-width) solid var(--border-color);
  font-size: 14px;
  color: var(--text-color);
}
.field-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 310px), 1fr));
  gap: 14px 20px;
}
.field-grid :deep(.el-form-item) {
  min-width: 0;
  margin: 0;
}
.process-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 18px;
}
.process-settings :deep(.el-alert) {
  margin: 12px 0;
}
.probe-result {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 6px 12px;
  font-size: 13px;
  line-height: 1.5;
}
.probe-result dt {
  color: var(--text-color-secondary);
}
.probe-result dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
