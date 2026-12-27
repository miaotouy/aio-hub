<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import {
  FolderOpen,
  Globe,
  Monitor,
  Network,
  Plus,
  ScanSearch,
  Server,
  Trash2,
} from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { isBrowserOrTest } from "@/platform/core/env";
import { open } from "@/platform/native/dialog";
import { platform } from "@/platform/native/os";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  desktopStartup,
  type ComfyConnection,
  type ComfyConnectionInput,
  type ComfyConnectionKind,
  type ComfyAuthMode,
  type ComfyConnectionTest,
  type ComfyLocalInstance,
} from "@/shared/runtime/comfyui";
import { execute, query } from "./comfyClient";

const visible = defineModel<boolean>({ required: true });
const props = defineProps<{
  connections: ComfyConnection[];
  selected?: ComfyConnection;
}>();
const emit = defineEmits<{
  saved: [connection: ComfyConnection];
  removed: [id: string];
}>();
const errors = createModuleErrorHandler("comfyui");
const kinds = [
  { label: "本机", value: "local" },
  { label: "局域网", value: "lan" },
  { label: "远程自建", value: "remote" },
  { label: "租用实例", value: "cloud" },
];
const kindIcons = {
  local: Monitor,
  lan: Network,
  remote: Globe,
  cloud: Server,
};
const editing = ref<ComfyConnection>();
const kind = ref<ComfyConnectionKind>("local");
const port = ref("");
const supportsDesktop =
  !isBrowserOrTest() && ["windows", "macos"].includes(platform());
const autoStart = ref(false);
const seconds = ref<number>(desktopStartup.defaultSeconds);
const name = ref("");
const api = ref("");
const editor = ref("");
const mode = ref<ComfyAuthMode | "none">("none");
const credential = ref("");
const retainsAuth = computed(() => {
  const current = editing.value;
  return (
    !!current?.authRef &&
    current.authMode === mode.value &&
    api.value.trim().replace(/\/+$/, "") === current.apiBaseUrl
  );
});
watch(mode, () => {
  credential.value = "";
});
const busy = ref(false);
const problem = ref("");
const test = ref<ComfyConnectionTest>();
const found = ref<ComfyLocalInstance[]>();
const picked = ref<ComfyLocalInstance>();
const manualInstance = computed(() => {
  const item = picked.value;
  return item &&
    !autoStart.value &&
    String(item.port) === port.value &&
    (item.kind === "portable" || item.kind === "source")
    ? item
    : undefined;
});
const sources = {
  desktop: "Comfy Desktop",
  portable: "整合包 / 便携版",
  source: "源码版",
  service: "本机服务",
};
function existing(instance: ComfyLocalInstance) {
  return props.connections.find(
    (c) => c.kind === "local" && c.port === instance.port
  );
}
function scan(chooseFolder = false) {
  void perform(async () => {
    const directory = chooseFolder
      ? await open({
          directory: true,
          multiple: false,
          title: "选择 ComfyUI 或整合包目录",
        })
      : undefined;
    if (directory === null) return;
    found.value = await query("scanLocal", directory ? { directory } : {});
  });
}
function pick(instance: ComfyLocalInstance) {
  const current = existing(instance);
  edit(current);
  picked.value = instance;
  if (current) return;
  port.value = String(instance.port);
  name.value = instance.name;
  autoStart.value = supportsDesktop && !!instance.desktopAutoLaunch;
}
const dirty = computed(() => {
  const c = editing.value;
  if (!c || c.kind !== kind.value) return true;
  return kind.value === "local"
    ? String(c.port) !== port.value ||
        autoStart.value !== !!c.desktopStartupSeconds ||
        (autoStart.value && seconds.value !== c.desktopStartupSeconds) ||
        name.value !== (c.name === `本机 ${c.port}` ? "" : c.name)
    : c.name !== name.value ||
        c.apiBaseUrl !== api.value ||
        (c.editorUrl ?? "") !== editor.value ||
        mode.value !== (c.authMode ?? "none") ||
        !!credential.value;
});
function edit(connection?: ComfyConnection) {
  found.value = undefined;
  picked.value = undefined;
  editing.value = connection;
  kind.value = connection?.kind ?? "local";
  port.value = String(connection?.port ?? 8188);
  autoStart.value = !!connection?.desktopStartupSeconds;
  seconds.value =
    connection?.desktopStartupSeconds ?? desktopStartup.defaultSeconds;
  name.value =
    connection?.kind === "local" &&
    connection.name === `本机 ${connection.port}`
      ? ""
      : (connection?.name ?? "");
  api.value = connection?.apiBaseUrl ?? "";
  editor.value = connection?.editorUrl ?? "";
  mode.value = connection?.authMode ?? "none";
  credential.value = "";
  problem.value = "";
  test.value = undefined;
}
watch(visible, (open) => {
  if (open) edit(props.selected ?? props.connections[0]);
  else credential.value = "";
});
async function perform(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  problem.value = "";
  test.value = undefined;
  try {
    await action();
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "操作失败，请重试";
    errors.handle(e, { showToUser: false });
  } finally {
    busy.value = false;
  }
}
function save() {
  if (!dirty.value) return;
  const current = editing.value;
  const id = current ? { connectionId: current.connectionId } : {};
  let input: ComfyConnectionInput;
  if (kind.value === "local") {
    if (
      !/^\d+$/.test(port.value) ||
      Number(port.value) < 1 ||
      Number(port.value) > 65535
    ) {
      problem.value = "请输入 1 到 65535 之间的端口号";
      return;
    }
    input = {
      ...id,
      kind: "local",
      port: Number(port.value),
      ...(autoStart.value && { desktopStartupSeconds: seconds.value }),
      ...(name.value.trim() && { name: name.value.trim() }),
    };
  } else {
    if (!name.value.trim() || !api.value.trim()) {
      problem.value = "请填写连接名称与完整 API 地址";
      return;
    }
    if (
      mode.value !== "none" &&
      !credential.value.trim() &&
      !retainsAuth.value
    ) {
      problem.value = "请为当前 API 地址填写认证信息，或选择无需认证";
      return;
    }
    input = {
      ...id,
      kind: kind.value,
      name: name.value.trim(),
      apiBaseUrl: api.value.trim(),
      ...(editor.value.trim() && { editorUrl: editor.value.trim() }),
      ...(mode.value === "none"
        ? current?.authRef
          ? { auth: null }
          : {}
        : credential.value.trim()
          ? { auth: { mode: mode.value, value: credential.value } }
          : {}),
    };
  }
  void perform(async () => {
    const saved = await execute("saveConnection", input);
    emit("saved", saved);
    edit(saved);
  });
}
function probe() {
  const current = editing.value;
  if (!current || dirty.value) return;
  void perform(async () => {
    test.value = await execute("testConnection", {
      connectionId: current.connectionId,
    });
  });
}
async function remove() {
  const current = editing.value;
  if (!current) return;
  const ok = await ElMessageBox.confirm(
    `删除「${current.name}」？${current.kind === "local" ? "" : "此连接各地址的认证信息将一起删除。"}应用和已填参数会保留，请为关联应用重新选择运行位置。`,
    "删除连接",
    { lockScroll: false, confirmButtonText: "删除", cancelButtonText: "取消" }
  ).then(
    () => true,
    () => false
  );
  if (!ok) return;
  await perform(async () => {
    await execute("removeConnection", { connectionId: current.connectionId });
    emit("removed", current.connectionId);
    edit(
      props.connections.find((c) => c.connectionId !== current.connectionId)
    );
  });
}
</script>

<template>
  <BaseDialog
    v-model="visible"
    title="管理连接"
    width="750px"
    height="492px"
    max-width="calc(100vw - 28px)"
    max-height="calc(100vh - var(--titlebar-height, 36px) - 24px)"
    content-class="comfy-connection-content"
    :before-close="() => !busy"
  >
    <div class="manager">
      <aside class="connections" aria-label="连接列表">
        <div class="row">
          <strong>已保存</strong>
          <el-button
            :icon="Plus"
            link
            type="primary"
            :disabled="busy"
            @click="edit()"
            >新增连接</el-button
          >
        </div>
        <div class="saved-list">
          <small v-if="!connections.length">暂无连接</small>
          <button
            v-for="c in connections"
            :key="c.connectionId"
            type="button"
            class="connection"
            :disabled="busy"
            :aria-pressed="!found && editing?.connectionId === c.connectionId"
            :title="c.name + ' · ' + c.apiBaseUrl"
            @click="edit(c)"
          >
            <component :is="kindIcons[c.kind]" :size="16" aria-hidden="true" />
            <strong class="truncate">{{ c.name }}</strong>
            <small class="truncate">{{
              c.kind === "local"
                ? c.apiBaseUrl.replace(/^http:\/\//, "")
                : c.apiBaseUrl
            }}</small>
          </button>
        </div>
        <el-button :icon="ScanSearch" :disabled="busy" @click="scan()"
          >扫描本机</el-button
        >
      </aside>
      <div class="details" v-loading="busy">
        <section v-if="found" class="results" aria-label="扫描结果">
          <div class="row">
            <strong role="status">发现 {{ found.length }} 个本机实例</strong>
            <el-button
              :icon="FolderOpen"
              link
              type="primary"
              :disabled="busy"
              @click="scan(true)"
              >选择目录</el-button
            >
          </div>
          <small v-if="!found.length"
            >请选择整合包根目录或含 main.py 的 ComfyUI
            文件夹，也可以返回手动填写端口。</small
          >
          <div class="instances">
            <div
              v-for="item in found"
              :key="[item.path, item.port].join(':')"
              class="instance"
            >
              <div class="row">
                <div class="instance-name">
                  <strong class="truncate" :title="item.name">{{
                    item.name
                  }}</strong>
                  <span
                    >端口 {{ item.port
                    }}{{ item.defaultPort ? "（默认）" : "" }}</span
                  >
                </div>
                <el-button
                  type="primary"
                  plain
                  size="small"
                  :disabled="busy"
                  @click="pick(item)"
                  >{{ existing(item) ? "查看已有连接" : "填入连接" }}</el-button
                >
              </div>
              <small class="metadata">
                <span class="state" :class="{ ok: item.online }">{{
                  item.online ? "端口在线" : "未连接"
                }}</span>
                <span>{{ sources[item.kind] }}</span>
                <span v-if="item.kind === 'desktop'">{{
                  item.desktopAutoLaunch
                    ? "随 Desktop 启动"
                    : "在 Desktop 中启动"
                }}</span>
                <span v-else-if="item.kind !== 'service'">手动启动</span>
              </small>
              <small v-if="item.path" class="truncate" :title="item.path">{{
                item.path
              }}</small>
            </div>
          </div>
        </section>
        <form
          v-else
          :key="editing?.connectionId"
          :class="{ remote: kind !== 'local' }"
          @submit.prevent="save"
          @input="problem = ''"
        >
          <strong v-if="editing" class="type-heading">
            <component :is="kindIcons[kind]" :size="16" aria-hidden="true" />
            {{ kinds.find((k) => k.value === kind)?.label }}连接
          </strong>
          <el-segmented
            v-else
            v-model="kind"
            :options="kinds"
            :disabled="busy"
            aria-label="连接类型"
          />
          <div :class="{ 'local-fields': kind === 'local' }">
            <label
              >连接名称<el-input
                v-model="name"
                aria-label="连接名称"
                :placeholder="
                  kind === 'local' ? `本机 ${port}` : '工作室显卡机'
                "
                :disabled="busy"
            /></label>
            <label v-if="kind === 'local'"
              >本机端口<el-input
                v-model="port"
                aria-label="本机端口"
                inputmode="numeric"
                :disabled="busy"
            /></label>
          </div>
          <template v-if="kind === 'local'">
            <section
              v-if="
                manualInstance ||
                supportsDesktop ||
                editing?.desktopStartupSeconds
              "
              class="startup"
            >
              <strong>启动设置</strong>
              <span v-if="manualInstance"
                >{{ manualInstance.name }} · 手动启动</span
              >
              <template v-else>
                <div class="row">
                  <span>运行工作流时自动打开 Comfy Desktop</span>
                  <el-switch
                    v-model="autoStart"
                    aria-label="运行工作流时自动打开 Comfy Desktop"
                    :disabled="busy"
                  />
                </div>
                <template v-if="autoStart">
                  <div class="row">
                    <span>启动等待时间（秒）</span>
                    <el-input-number
                      v-model="seconds"
                      aria-label="启动等待时间（秒）"
                      :min="desktopStartup.min"
                      :max="desktopStartup.max"
                      :precision="0"
                      :step="10"
                      :value-on-clear="desktopStartup.defaultSeconds"
                      :disabled="busy"
                    />
                  </div>
                  <small
                    >在 Desktop
                    首页右键实例，开启「自动启动」并核对端口。</small
                  >
                </template>
                <small v-else>关闭此选项时，工作流只连接已启动的服务。</small>
              </template>
            </section>
          </template>
          <template v-else>
            <label
              >API 基址<el-input
                v-model="api"
                aria-label="API 基址"
                placeholder="https://example.com/comfy"
                :disabled="busy"
            /></label>
            <label
              >编辑器网址<el-input
                v-model="editor"
                aria-label="编辑器网址"
                placeholder="留空仅使用 API"
                :disabled="busy"
            /></label>
            <label
              >API 认证
              <el-select v-model="mode" aria-label="API 认证" :disabled="busy">
                <el-option label="无需认证" value="none" />
                <el-option label="Bearer" value="bearer" />
                <el-option label="X-API-Key" value="api-key" />
                <el-option label="Basic" value="basic" />
              </el-select>
            </label>
            <label v-if="mode !== 'none'"
              >{{ mode === "basic" ? "用户名:密码" : "密钥" }}
              <el-input
                v-model="credential"
                type="password"
                autocomplete="new-password"
                aria-label="API 凭据"
                :disabled="busy"
                :placeholder="
                  retainsAuth
                    ? '已保存，留空保留'
                    : mode === 'basic'
                      ? '用户名:密码'
                      : '填写服务提供的密钥'
                "
              />
            </label>
            <small
              v-if="
                mode !== 'none' &&
                api.trim().toLowerCase().startsWith('http://')
              "
              class="warning"
              >HTTP 会明文传输认证信息，请优先使用 HTTPS。</small
            >
            <small v-else-if="editing?.authRef && mode === 'none'"
              >保存后将清除所填地址的认证信息，该地址的历史任务可能需要重新授权。</small
            >
            <small v-else>适用于标准 ComfyUI 接口。编辑器网页单独登录。</small>
          </template>
        </form>
        <div v-if="problem" class="feedback error" role="alert">
          {{ problem }}
        </div>
        <div
          v-else-if="test && !dirty && !found"
          class="feedback"
          role="status"
        >
          <div class="state" :class="test.api.ok ? 'ok' : 'error'">
            API · {{ test.api.message }}
          </div>
          <div
            class="state"
            :class="test.editor && (test.editor.ok ? 'ok' : 'error')"
          >
            编辑器 · {{ test.editor?.message ?? "未配置入口" }}
          </div>
        </div>
        <small v-else-if="editing && dirty && !found" class="feedback"
          >保存后可测试连接。已提交的任务仍从原地址取回。</small
        >
      </div>
    </div>
    <template #footer>
      <el-button
        v-if="found"
        :disabled="busy"
        @click="
          found = undefined;
          problem = '';
        "
        >返回</el-button
      >
      <div v-else class="actions">
        <el-button
          v-if="editing"
          text
          type="danger"
          :icon="Trash2"
          :disabled="busy"
          @click="remove"
          >删除连接</el-button
        >
        <span />
        <template v-if="dirty">
          <el-button :disabled="busy" @click="visible = false">取消</el-button>
          <el-button type="primary" :disabled="busy" @click="save"
            >保存连接</el-button
          >
        </template>
        <template v-else>
          <el-button :disabled="busy" @click="probe">测试连接</el-button>
          <el-button type="primary" :disabled="busy" @click="visible = false"
            >完成</el-button
          >
        </template>
      </div>
    </template>
  </BaseDialog>
</template>

<style scoped>
:global(.dialog-content.comfy-connection-content) {
  padding: 0;
}
.manager {
  display: grid;
  grid-template-columns: clamp(164px, 30%, 218px) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  height: 100%;
  color: var(--text-color);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.connections,
.details,
.results,
form,
label,
.startup {
  display: flex;
  flex-direction: column;
}
.connections {
  border-right: 1px solid var(--border-color);
  padding: 16px 12px;
  gap: 10px;
}
.connections .row {
  padding-inline: 5px;
}
.row,
.type-heading,
.instance-name,
.metadata,
.state,
.actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.row {
  justify-content: space-between;
}
.connections .row,
.results > .row,
.type-heading {
  min-height: 32px;
  font-size: 14px;
}
.saved-list,
.instances,
form {
  flex: 1;
  overflow: auto;
}
.saved-list > small {
  padding: 8px;
}
.connection {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr);
  align-items: center;
  gap: 2px 8px;
  width: 100%;
  margin-bottom: 4px;
  padding: 9px 8px;
  color: inherit;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.connection small {
  grid-column: 2;
}
.connection:hover {
  background: color-mix(in srgb, var(--el-color-primary) 6%, transparent);
}
.connection[aria-pressed="true"] {
  background: color-mix(in srgb, var(--el-color-primary) 11%, transparent);
  border-color: color-mix(in srgb, var(--el-color-primary) 38%, transparent);
}
.connection[aria-pressed="true"] svg,
.type-heading svg {
  color: var(--el-color-primary);
}
.truncate {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.results,
form {
  min-height: 0;
  padding: 16px 20px;
  gap: 12px;
}
.results {
  flex: 1;
}
.instance {
  padding: 12px 0;
  border-top: 1px solid var(--border-color);
}
.instance-name,
label {
  min-width: 0;
}
.instance-name span {
  color: var(--el-text-color-regular);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.metadata {
  flex-wrap: wrap;
  gap: 2px 14px;
  margin: 3px 0;
}
.state {
  gap: 6px;
}
.state::before {
  content: "";
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}
.local-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 116px;
  gap: 12px;
}
label {
  gap: 5px;
}
.remote label {
  display: grid;
  grid-template-columns: 80px minmax(0, 1fr);
  align-items: center;
}
.remote > small {
  margin-left: 85px;
}
.startup,
.feedback {
  border-top: 1px solid var(--border-color);
  padding-top: 14px;
}
.startup {
  gap: 8px;
  margin-top: 4px;
}
.startup .el-input-number {
  width: 116px;
}
small,
.feedback {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.feedback {
  padding: 9px 0;
  margin: 0 20px;
  max-height: 35%;
  overflow: auto;
  flex: none;
}
.warning {
  color: var(--el-color-warning);
}
.ok {
  color: var(--el-color-success);
}
.error {
  color: var(--el-color-danger);
}
.actions {
  width: 100%;
}
.actions .el-button {
  margin-left: 0;
}
.actions span {
  flex: 1;
}
@media (max-height: 530px) {
  form {
    padding-block: 8px;
    gap: 6px;
  }
  .type-heading {
    min-height: 22px;
  }
  .startup {
    padding-top: 6px;
    margin-top: 0;
    gap: 3px;
  }
  .feedback {
    padding-block: 5px;
  }
}
@media (max-width: 670px) {
  .connections {
    padding-inline: 8px;
  }
  .connections .row {
    padding-inline: 0;
  }
  .results,
  form {
    padding-inline: 12px;
  }
  .feedback {
    margin-inline: 12px;
  }
  .local-fields {
    grid-template-columns: minmax(0, 1fr) 88px;
  }
}
</style>
