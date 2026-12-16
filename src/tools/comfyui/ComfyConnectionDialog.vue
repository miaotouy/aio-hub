<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { Plus, Trash2 } from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type {
  ComfyConnection,
  ComfyConnectionInput,
  ComfyConnectionKind,
  ComfyAuthMode,
  ComfyConnectionTest,
} from "@/shared/runtime/comfyui";
import { execute } from "./comfyClient";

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
const editing = ref<ComfyConnection>();
const kind = ref<ComfyConnectionKind>("local");
const port = ref("");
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
const dirty = computed(() => {
  const c = editing.value;
  if (!c || c.kind !== kind.value) return true;
  return kind.value === "local"
    ? String(c.port) !== port.value ||
        name.value !== (c.name === `本机 ${c.port}` ? "" : c.name)
    : c.name !== name.value ||
        c.apiBaseUrl !== api.value ||
        (c.editorUrl ?? "") !== editor.value ||
        mode.value !== (c.authMode ?? "none") ||
        !!credential.value;
});
function edit(connection?: ComfyConnection) {
  editing.value = connection;
  kind.value = connection?.kind ?? "local";
  port.value = String(connection?.port ?? 8188);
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
    width="720px"
    :before-close="() => !busy"
  >
    <div class="manager">
      <div class="connections">
        <el-button :icon="Plus" :disabled="busy" @click="edit()"
          >新增连接</el-button
        >
        <button
          v-for="c in connections"
          :key="c.connectionId"
          type="button"
          :disabled="busy"
          :aria-pressed="editing?.connectionId === c.connectionId"
          :title="c.apiBaseUrl"
          @click="edit(c)"
        >
          <strong>{{ c.name }}</strong
          ><small>{{ c.apiBaseUrl }}</small>
        </button>
      </div>
      <form v-loading="busy" @submit.prevent="save">
        <el-segmented
          v-model="kind"
          :options="kinds"
          :disabled="busy || !!editing"
          aria-label="连接类型"
        />
        <label
          >连接名称<el-input
            v-model="name"
            aria-label="连接名称"
            :placeholder="kind === 'local' ? `本机 ${port}` : '工作室显卡机'"
            :disabled="busy"
        /></label>
        <template v-if="kind === 'local'">
          <label
            >本机端口<el-input
              v-model="port"
              aria-label="本机端口"
              inputmode="numeric"
              :disabled="busy"
          /></label>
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
            >编辑器网址（可选）<el-input
              v-model="editor"
              aria-label="编辑器网址"
              placeholder="留空仅使用 API"
              :disabled="busy"
          /></label>
          <div class="auth-row">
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
          </div>
          <small
            v-if="
              mode !== 'none' && api.trim().toLowerCase().startsWith('http://')
            "
            class="warning"
            >HTTP 会明文传输认证信息，请优先使用 HTTPS。</small
          >
          <small v-else-if="editing?.authRef && mode === 'none'"
            >保存后将清除所填地址的认证信息，该地址的历史任务可能需要重新授权。</small
          >
          <small v-else>适用于标准 ComfyUI 接口。编辑器网页单独登录。</small>
        </template>
        <small v-if="editing && dirty"
          >保存后可测试新地址。已提交的任务仍从原地址取回。</small
        >
        <div v-if="test && !dirty" role="status">
          <div :class="test.api.ok ? 'ok' : 'error'">
            API · {{ test.api.message }}
          </div>
          <div :class="test.editor && (test.editor.ok ? 'ok' : 'error')">
            编辑器 · {{ test.editor?.message ?? "未配置入口" }}
          </div>
        </div>
        <div v-if="problem" class="error" role="alert">{{ problem }}</div>
      </form>
    </div>
    <template #footer>
      <div class="actions">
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
        <el-button :disabled="busy || dirty" @click="probe">测试连接</el-button>
        <el-button type="primary" :disabled="busy || !dirty" @click="save"
          >保存连接</el-button
        >
        <el-button :disabled="busy" @click="visible = false">{{
          dirty ? "取消" : "完成"
        }}</el-button>
      </div>
    </template>
  </BaseDialog>
</template>

<style scoped>
.manager {
  display: grid;
  grid-template-columns: minmax(140px, 31%) minmax(0, 1fr);
  gap: 20px;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.connections,
form,
label {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.connections {
  border-right: 1px solid var(--border-color);
  padding-right: 14px;
  max-height: 48vh;
  overflow: auto;
}
.connections button[aria-pressed] {
  color: var(--text-color);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  padding: 9px;
  text-align: left;
  cursor: pointer;
  font: inherit;
  overflow-wrap: anywhere;
}
.connections button[aria-pressed]:hover,
.connections button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
.connections button[aria-pressed="true"] {
  border-color: color-mix(in srgb, var(--el-color-primary) 40%, transparent);
}
.auth-row {
  display: grid;
  grid-template-columns: minmax(125px, 38%) minmax(0, 1fr);
  gap: 12px;
}
.warning {
  color: var(--el-color-warning);
}
form {
  gap: 14px;
  min-height: 230px;
}
small {
  display: block;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.ok {
  color: var(--el-color-success);
}
.error {
  color: var(--el-color-danger);
}
.actions {
  display: flex;
  align-items: center;
  width: 100%;
  flex-wrap: wrap;
  row-gap: 8px;
}
.actions span {
  flex: 1;
}
</style>
