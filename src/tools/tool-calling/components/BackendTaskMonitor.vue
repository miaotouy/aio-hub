<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import {
  bunSnippetMethod,
  closeSessionShellMethod,
  sessionShellMethod,
} from "@/shared/runtime/process-settings";
import { customMessage } from "@/utils/customMessage";
import { ruleFromProcessApproval } from "@/shared/runtime/process-permissions";
import { ElMessageBox } from "element-plus";
import CanvasCandidateDiff from "@/tools/web-canvas/components/CanvasCandidateDiff.vue";
import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";
import {
  needsFileRecovery as needsRecovery,
  isRecoverableFileTask,
} from "@/shared/runtime/file-recovery";
import { backendToolsClient } from "@/services/backend-tools-client";
import { toolCatalog } from "@/services/tool-catalog";
import type {
  ToolTaskSnapshot,
  ToolTaskStatus,
  ToolTaskHistoryCursor,
} from "@/shared/runtime/tools";

const tasks = shallowRef<ToolTaskSnapshot[]>([]);
const selectedId = ref("");
const selected = shallowRef<ToolTaskSnapshot>();
const selectedRecoveryVersion = ref<string>();
const detailLoading = ref(false);
const detailError = ref("");
const nextPage = shallowRef<ToolTaskHistoryCursor>();
let pages = 1;
let detailVersion = 0;
const error = ref("");
const actionError = ref("");
const importWarning = ref("");
const loading = ref(false);
const acting = ref(false);
let disposed = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const labels: Record<ToolTaskStatus, string> = {
  accepted: "已接收",
  running: "执行中",
  waitingApproval: "等待审批",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  interrupted: "已中断",
};
const active = (task: ToolTaskSnapshot) =>
  ["accepted", "running", "waitingApproval"].includes(task.status);
const title = (task: ToolTaskSnapshot) => {
  const tool = toolCatalog.get(task.toolId);
  const method = tool?.methods.find((method) => method.name === task.method);
  return tool
    ? `${tool.name} · ${method?.displayName ?? "执行"}`
    : (task.legacyAsync?.toolName ?? "工具任务");
};
const now = ref(Date.now());
const sessionTask = computed(
  () =>
    selected.value?.toolId === "process" &&
    selected.value.method === sessionShellMethod
);
const processTask = computed(
  () =>
    sessionTask.value ||
    (selected.value?.toolId === "process" &&
      ["run", "shell", bunSnippetMethod].includes(selected.value.method))
);
const sessionResult = computed(() => {
  const value = selected.value?.result;
  if (
    !sessionTask.value ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  )
    return;
  const { cwd, message, sessionState, state, shell } = value;
  return {
    cwd: typeof cwd === "string" ? cwd : undefined,
    message: typeof message === "string" ? message : undefined,
    ended: sessionState === "ended" || state === "closed",
    shell: typeof shell === "string" ? shell : undefined,
  };
});
const processResult = computed(() => {
  const value = selected.value?.result;
  if (
    !processTask.value ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  )
    return;
  const { stdout, stderr, exitCode, durationMs, truncated } = value;
  if (
    typeof stdout === "string" &&
    typeof stderr === "string" &&
    (typeof exitCode === "number" || exitCode === null) &&
    typeof durationMs === "number"
  )
    return {
      stdout,
      stderr,
      exitCode,
      durationMs,
      truncated: truncated === true,
    };
});
function formatDuration(ms: number) {
  if (ms < 1000) return `${Math.max(0, ms)} 毫秒`;
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
}
const processElapsed = computed(() => {
  const value = selected.value?.progress?.data;
  if (
    !processTask.value ||
    selected.value?.status !== "running" ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof value.startedAt !== "number"
  )
    return;
  return formatDuration(
    Math.floor(Math.max(0, now.value - value.startedAt) / 1000) * 1000
  );
});
const processApproval = computed(() => {
  const details = selected.value?.approval?.details;
  if (typeof details?.executable !== "string" || !Array.isArray(details.args))
    return undefined;
  return details;
});
const ruleDraftFor = ref("");
const ruleDraft = computed(() => {
  const task = selected.value;
  if (
    !task?.approval?.processRuleAgentId ||
    task.approval.phase === "arbitrating"
  )
    return undefined;
  return ruleFromProcessApproval(task.method, task.approval.details, "allow");
});
async function readSelected() {
  const id = selectedId.value;
  if (!id) {
    selected.value = undefined;
    return;
  }
  const summary = tasks.value.find((task) => task.id === id);
  if (
    selected.value?.id === id &&
    summary &&
    !active(selected.value) &&
    !needsRecovery(selected.value) &&
    selected.value.updatedAt === summary.updatedAt &&
    selected.value.status === summary.status &&
    selected.value.error?.code === summary.error?.code &&
    selected.value.resultClearedAt === summary.resultClearedAt &&
    selected.value.fileRecoveryResolvedAt === summary.fileRecoveryResolvedAt
  )
    return;
  const version = ++detailVersion;
  detailLoading.value = true;
  try {
    const value = await backendToolsClient.read(id);
    if (disposed || version !== detailVersion || selectedId.value !== id)
      return;
    selected.value = value.snapshot;
    selectedRecoveryVersion.value = value.fileRecoveryVersion;
    detailError.value = "";
  } catch (failure) {
    if (!disposed && version === detailVersion && selectedId.value === id)
      detailError.value =
        failure instanceof Error ? failure.message : "任务读取失败，请重试";
  } finally {
    if (version === detailVersion) detailLoading.value = false;
  }
}
function selectTask(id: string) {
  detailVersion++;
  selectedId.value = id;
  selected.value = undefined;
  selectedRecoveryVersion.value = undefined;
  detailError.value = "";
  void readSelected();
}
async function refresh() {
  if (loading.value || disposed) return;
  loading.value = true;
  try {
    const value: ToolTaskSnapshot[] = [];
    let before: ToolTaskHistoryCursor | undefined;
    for (let page = 0; page < pages; page++) {
      const result = await backendToolsClient.taskHistory({
        limit: 50,
        ...(before ? { before } : {}),
      });
      if (disposed) return;
      if (page === 0) importWarning.value = result.importWarning ?? "";
      value.push(...result.tasks);
      before = result.next;
      if (!before) break;
    }
    tasks.value = value;
    nextPage.value = before;
    if (!selectedId.value && value.length) selectedId.value = value[0].id;
    await readSelected();
    error.value = "";
  } catch (failure) {
    if (!disposed)
      error.value =
        failure instanceof Error ? failure.message : "任务连接失败，请重试";
  } finally {
    loading.value = false;
  }
}
async function loadMore() {
  if (!nextPage.value || loading.value) return;
  pages++;
  await refresh();
}
async function poll() {
  now.value = Date.now();
  await refresh();
  if (!disposed) timer = setTimeout(poll, 1000);
}
async function closeShellSession() {
  const task = selected.value;
  if (!sessionTask.value || !task?.owner || !task.agent || acting.value) return;
  acting.value = true;
  actionError.value = "";
  try {
    await backendToolsClient.execute("process", closeSessionShellMethod, {
      agentId: task.agent.id,
      sessionId: task.owner.sessionId,
    });
    if (!disposed)
      customMessage.success("会话 Shell 已关闭；下次执行将启动新环境");
    await refresh();
  } catch (failure) {
    if (!disposed && selectedId.value === task.id)
      actionError.value =
        failure instanceof Error
          ? failure.message
          : "关闭会话 Shell 失败，请重试";
  } finally {
    acting.value = false;
  }
}
async function act(
  decision: "approve" | "deny" | "cancel",
  rememberProcessRule = false
) {
  const task = selected.value;
  if (!task || acting.value) return;
  acting.value = true;
  actionError.value = "";
  try {
    if (decision === "cancel") await backendToolsClient.cancel(task.id);
    else if (task.approval?.status === "pending")
      await backendToolsClient.resolveApproval({
        taskId: task.id,
        approvalId: task.approval.id,
        decision,
        ...(rememberProcessRule ? { rememberProcessRule: true } : {}),
      });
    await refresh();
  } catch (failure) {
    if (!disposed)
      actionError.value =
        failure instanceof Error ? failure.message : "操作失败，请刷新后重试";
  } finally {
    acting.value = false;
  }
}
function applySnapshot(snapshot: ToolTaskSnapshot) {
  if (disposed) return;
  const { result: _body, ...summary } = snapshot;
  tasks.value = tasks.value.map((current) =>
    current.id === snapshot.id ? summary : current
  );
  if (selectedId.value === snapshot.id) {
    detailVersion++;
    selected.value = snapshot;
    selectedRecoveryVersion.value = undefined;
    detailLoading.value = false;
  }
}
async function resolveRecovery() {
  const task = selected.value;
  const version = selectedRecoveryVersion.value;
  if (
    !task ||
    !version ||
    acting.value ||
    active(task) ||
    !isRecoverableFileTask(task) ||
    !needsRecovery(task)
  )
    return;
  acting.value = true;
  actionError.value = "";
  try {
    try {
      await ElMessageBox.confirm(
        "请先检查结果中的源路径、目标路径和保留文件，完成所需的手动整理后再确认。确认会保存处理状态，执行结果可另行清除。",
        "确认文件恢复已处理",
        {
          type: "warning",
          confirmButtonText: "已检查并处理",
          cancelButtonText: "继续检查",
          lockScroll: false,
        }
      );
    } catch (failure) {
      if (failure === "cancel" || failure === "close") return;
      throw failure;
    }
    applySnapshot(
      await backendToolsClient.resolveFileRecovery(task.id, version)
    );
  } catch (failure) {
    if (!disposed)
      actionError.value =
        failure instanceof Error ? failure.message : "确认失败，请刷新后重试";
  } finally {
    acting.value = false;
  }
}
async function clearResult() {
  const task = selected.value;
  if (
    !task ||
    active(task) ||
    needsRecovery(task) ||
    task.result === undefined ||
    acting.value
  )
    return;
  acting.value = true;
  actionError.value = "";
  try {
    try {
      await ElMessageBox.confirm(
        "清除这项任务保存的执行结果？任务状态、审批记录和已写入聊天的内容会保留。",
        "清除执行结果",
        {
          type: "warning",
          confirmButtonText: "清除结果",
          cancelButtonText: "保留",
          lockScroll: false,
        }
      );
    } catch (failure) {
      if (failure === "cancel" || failure === "close") return;
      throw failure;
    }
    const cleared = await backendToolsClient.clearTaskResult(task.id);
    applySnapshot(cleared);
  } catch (failure) {
    if (!disposed)
      actionError.value =
        failure instanceof Error ? failure.message : "清理失败，请稍后重试";
  } finally {
    acting.value = false;
  }
}
onMounted(poll);
onUnmounted(() => {
  disposed = true;
  clearTimeout(timer);
});
</script>

<template>
  <section class="task-workspace">
    <header class="task-toolbar">
      <div>
        <strong>后台任务</strong><span>已接收的任务可在刷新后继续查看</span>
      </div>
      <el-button size="small" :loading="loading" @click="refresh"
        >刷新</el-button
      >
    </header>
    <div v-if="error || actionError" class="task-error" role="alert">
      {{ error || actionError }}
    </div>
    <div v-if="importWarning" class="task-error" role="status">
      {{ importWarning }}
    </div>
    <div class="task-columns">
      <nav class="task-list" aria-label="任务列表">
        <p v-if="!tasks.length" class="task-placeholder">暂无任务</p>
        <button
          v-for="task in tasks"
          :key="task.id"
          class="task-row"
          :class="{ selected: task.id === selectedId }"
          @click="selectTask(task.id)"
        >
          <strong>{{ title(task) }}</strong>
          <span
            >{{ labels[task.status] }} ·
            {{ new Date(task.createdAt).toLocaleString() }}</span
          >
        </button>
        <el-button
          v-if="nextPage"
          class="history-more"
          :loading="loading"
          @click="loadMore"
          >加载更早任务</el-button
        >
      </nav>
      <article
        class="task-detail"
        :class="{ 'has-selection': selected }"
        :aria-busy="detailLoading"
      >
        <p v-if="detailError" class="task-error" role="alert">
          {{ detailError }}
        </p>
        <template v-if="selected">
          <header class="detail-header">
            <h3>{{ title(selected) }}</h3>
            <span>{{ labels[selected.status] }}</span>
          </header>
          <p v-if="processElapsed">已运行 {{ processElapsed }}</p>
          <p v-else-if="selected.progress && active(selected)">
            {{ selected.progress.message }}
          </p>
          <div
            v-if="selected.error"
            class="task-error"
            :class="{
              'task-error-settled':
                selected.fileRecoveryResolvedAt !== undefined,
            }"
            :role="
              selected.fileRecoveryResolvedAt !== undefined
                ? undefined
                : 'alert'
            "
          >
            <span v-if="selected.fileRecoveryResolvedAt !== undefined"
              >原执行提示：</span
            >{{ selected.error.message }}
          </div>
          <section
            v-if="
              selected.status === 'waitingApproval' &&
              selected.approval?.status === 'pending'
            "
            class="task-approval"
          >
            <h4>{{ selected.approval.title }}</h4>
            <CanvasCandidateDiff
              v-if="
                selected.approval.details.type === 'canvasFileEdit' &&
                typeof selected.approval.details.candidateId === 'string'
              "
              :candidate-id="selected.approval.details.candidateId"
            />
            <template v-else-if="processApproval">
              <p>{{ processApproval.permission }}</p>
              <dl class="approval-fields">
                <dt>程序</dt>
                <dd>{{ processApproval.executable }}</dd>
                <dt>工作目录</dt>
                <dd>{{ processApproval.cwd }}</dd>
                <dt>执行时限</dt>
                <dd>{{ Number(processApproval.timeoutMs) / 1000 }} 秒</dd>
              </dl>
              <h5>
                {{
                  typeof processApproval.script === "string"
                    ? `完整 ${processApproval.language ?? processApproval.shell} 脚本`
                    : "命令参数"
                }}
              </h5>
              <pre>{{
                typeof processApproval.script === "string"
                  ? processApproval.script
                  : JSON.stringify(processApproval.args, null, 2)
              }}</pre>
            </template>
            <template v-else-if="selected.approval.kind === 'tool'">
              <p>{{ selected.approval.details.description }}</p>
              <pre>{{
                JSON.stringify(selected.approval.details.args, null, 2)
              }}</pre>
            </template>
            <pre v-else>{{
              JSON.stringify(selected.approval.details, null, 2)
            }}</pre>
            <p v-if="selected.approval.phase === 'arbitrating'">
              AI 正在审核此请求。
            </p>
            <template v-else>
              <div class="task-actions">
                <el-button
                  type="primary"
                  :disabled="acting"
                  @click="act('approve')"
                  >{{ processApproval ? "仅本次允许" : "批准执行" }}</el-button
                >
                <el-button :disabled="acting" @click="act('deny')">{{
                  processApproval ? "仅本次拒绝" : "拒绝"
                }}</el-button>
                <el-button
                  v-if="ruleDraft"
                  :disabled="acting"
                  @click="ruleDraftFor = selected.approval.id"
                  >保存规则</el-button
                >
              </div>
              <div
                v-if="ruleDraft && ruleDraftFor === selected.approval.id"
                class="task-approval"
              >
                <p>
                  将上方的程序、{{
                    ruleDraft.method === "shell" ? "完整脚本" : "参数数组"
                  }}和工作目录保存到当前智能体的进程规则。
                </p>
                <div class="task-actions">
                  <el-button :disabled="acting" @click="act('approve', true)"
                    >保存并允许</el-button
                  >
                  <el-button
                    type="danger"
                    plain
                    :disabled="acting"
                    @click="act('deny', true)"
                    >保存并拒绝</el-button
                  >
                  <el-button :disabled="acting" @click="ruleDraftFor = ''"
                    >取消</el-button
                  >
                </div>
              </div>
            </template>
          </section>
          <div v-if="active(selected)" class="task-actions">
            <el-button :disabled="acting" @click="act('cancel')"
              >取消任务</el-button
            >
          </div>
          <div
            v-if="sessionTask && selected.owner && selected.agent"
            class="task-actions"
          >
            <el-button :disabled="acting" @click="closeShellSession"
              >关闭此聊天的会话 Shell</el-button
            >
          </div>
          <section
            v-if="needsRecovery(selected) && isRecoverableFileTask(selected)"
            class="task-approval"
          >
            <p>检查执行结果中的保留路径，并完成文件整理后确认。</p>
            <el-button
              :disabled="acting || active(selected) || !selectedRecoveryVersion"
              data-testid="task-resolve-recovery"
              @click="resolveRecovery"
              >确认已处理</el-button
            >
          </section>
          <p
            v-else-if="selected.fileRecoveryResolvedAt !== undefined"
            class="task-placeholder"
            role="status"
          >
            文件恢复已确认处理
          </p>
          <template v-if="selected.result !== undefined"
            ><div class="result-header">
              <h4>执行结果</h4>
              <el-button
                v-if="!active(selected)"
                size="small"
                :disabled="acting || needsRecovery(selected)"
                data-testid="task-clear-result"
                @click="clearResult"
                >清除结果</el-button
              >
            </div>
            <p v-if="needsRecovery(selected)" class="task-placeholder">
              请先处理文件恢复
            </p>
            <p v-if="sessionResult?.cwd" class="task-placeholder">
              {{ processResult ? "结束目录" : "当前目录" }}：{{
                sessionResult.cwd
              }}
            </p>
            <p v-if="sessionResult?.ended" class="task-placeholder">
              {{
                sessionResult.message ?? "会话 Shell 已结束，下次将启动新环境。"
              }}
            </p>
            <template v-if="processResult">
              <p class="task-placeholder">
                退出码：{{ processResult.exitCode ?? "未返回" }} · 用时：{{
                  formatDuration(processResult.durationMs)
                }}
              </p>
              <p v-if="processResult.truncated" class="task-placeholder">
                已达到输出上限，后续内容已截断。
              </p>
              <template v-if="processResult.stdout">
                <h5>标准输出</h5>
                <pre aria-label="标准输出">{{ processResult.stdout }}</pre>
              </template>
              <template v-if="processResult.stderr">
                <h5>标准错误</h5>
                <pre aria-label="标准错误">{{ processResult.stderr }}</pre>
              </template>
              <p
                v-if="!processResult.stdout && !processResult.stderr"
                class="task-placeholder"
              >
                命令没有输出。
              </p>
            </template>
            <pre v-else-if="!sessionResult">{{
              typeof selected.result === "string"
                ? selected.result
                : JSON.stringify(selected.result, null, 2)
            }}</pre>
          </template>
          <p
            v-else-if="selected.resultClearedAt !== undefined"
            class="task-placeholder"
            role="status"
          >
            执行结果已清除
          </p>
        </template>
        <p v-else class="task-placeholder">
          {{ detailLoading ? "正在读取任务…" : "选择任务查看进度、审批和结果" }}
        </p>
      </article>
    </div>
  </section>
</template>

<style scoped>
.task-workspace {
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  height: 100%;
  display: flex;
  flex-direction: column;
  color: var(--el-text-color-primary);
}
.task-toolbar,
.detail-header,
.result-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.task-toolbar {
  padding: 12px 16px;
  border-bottom: var(--border-width) solid var(--border-color);
}
.task-toolbar span {
  margin-left: 12px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.task-columns {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(220px, 30%) 1fr;
}
.task-list {
  overflow: auto;
  border-right: var(--border-width) solid var(--border-color);
}
.task-row {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  text-align: left;
  background: transparent;
  color: inherit;
  border: 0;
  border-bottom: var(--border-width) solid var(--border-color);
  cursor: pointer;
}
.history-more {
  margin: 12px;
}
.task-row strong {
  overflow-wrap: anywhere;
}
.task-row span {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.task-row:hover,
.task-row.selected {
  background: var(--el-fill-color-light);
}
.task-detail {
  min-width: 0;
  overflow: auto;
  padding: 16px 20px;
}
.detail-header h3 {
  margin: 0;
  font-size: 15px;
}
.detail-header span {
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
}
.task-approval {
  margin: 16px 0;
  padding: 12px;
  background: color-mix(in srgb, var(--el-color-warning) 12%, transparent);
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
}
.approval-fields {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 12px;
  font-size: 12px;
}
.approval-fields dt {
  color: var(--el-text-color-secondary);
}
.approval-fields dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.task-actions {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}
.task-error {
  padding: 10px 16px;
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
}
.task-error-settled {
  color: var(--el-text-color-secondary);
}
.task-placeholder {
  padding: 16px;
  color: var(--el-text-color-secondary);
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
  font-family: var(--font-family-mono, monospace);
}
@media (max-width: 680px) {
  .task-toolbar span {
    display: none;
  }
  .task-columns {
    grid-template-columns: minmax(150px, 36%) 1fr;
  }
  .task-detail {
    padding: 12px;
  }
}
</style>
