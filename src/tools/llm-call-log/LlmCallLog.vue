<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import { useElementSize } from "@vueuse/core";
import {
  ArrowDownToLine,
  CircleAlert,
  ChevronLeft,
  ChevronRight,
  ListFilter,
  RefreshCw,
  Settings2,
  X,
} from "lucide-vue-next";
import { ElMessageBox } from "element-plus";
import { useRouter } from "vue-router";
import { useToolsStore } from "@/stores/tools";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { backgroundJsRuntimeBridge as bridge } from "@/services/background-js-runtime-bridge";
import { backendSessionsClient } from "@/services/backend-sessions-client";
import { showSaveDialog } from "@/platform/modules/dialog";
import { emitTo } from "@/platform/native/events";
import {
  getCurrentWebviewWindow,
  WebviewWindow,
} from "@/platform/native/webview-window";
import { usePageActivity } from "@/composables/usePageActivity";
import { useDetachedManager } from "@/composables/useDetachedManager";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  callStatuses,
  retentionDays,
  type CallLogCursor,
  type CallLogDetail,
  type CallLogFacets,
  type CallLogFilter,
  type CallLogHealth,
  type CallLogPage,
  type CallLogRanking,
  type CallLogRankingDimension,
  type CallLogRankingMetric,
  type CallLogRankingQuery,
  type CallLogSettings,
  type CallLogStats,
  type CallRecord,
  type CallStatus,
} from "@/shared/runtime/call-logs";
import CallLogDashboard from "./CallLogDashboard.vue";
import CallLogDetails from "./CallLogDetails.vue";
import CallLogSpeed from "./CallLogSpeed.vue";
import CallLogRankings, { type DisplayedRanking } from "./CallLogRankings.vue";
import {
  cacheUsage,
  duration,
  number,
  purposeLabel,
  stamp,
  statusLabels,
  toolLabel,
} from "./labels";

const errorHandler = createModuleErrorHandler("CallLog");
const router = useRouter();
const tools = useToolsStore();
const detached = useDetachedManager();
const root = ref<HTMLElement>();
const pageActive = usePageActivity();
const { width } = useElementSize(root);
const inline = computed(() => width.value >= 1000);
type CallLogView = "logs" | "dashboard" | "rankings" | "speed";
type TimeSelection =
  { preset: "24h" | "7d" } | { preset: "custom"; range: [number, number] };
const defaultTime = (view: CallLogView): TimeSelection => ({
  preset: view === "rankings" ? "7d" : "24h",
});
const tab = ref<CallLogView>("logs");
const speedTime = shallowRef(defaultTime("speed"));
const speedRange = shallowRef<{ from: number; to: number }>();
const speedRangeKey = computed(() => JSON.stringify(speedTime.value));
const logTime = shallowRef(defaultTime("logs"));
const rankingTime = shallowRef(defaultTime("rankings"));
const activeTime = computed(() =>
  tab.value === "speed"
    ? speedTime
    : tab.value === "rankings"
      ? rankingTime
      : logTime
);
const time = computed({
  get: () => activeTime.value.value,
  set: (value: TimeSelection) => (activeTime.value.value = value),
});
const source = ref<"business" | "diagnostic" | "all">("business");
const tool = ref("");
const model = ref("");
const channel = ref("");
const status = ref<CallStatus | "">("");
const purpose = ref("");
const snapshot = shallowRef<{ filter: CallLogFilter; page: CallLogPage }>();
const facets = shallowRef<CallLogFacets>();
const stats = shallowRef<CallLogStats>();
const rankingDimension = ref<CallLogRankingDimension>("modelId");
const rankingMetric = ref<CallLogRankingMetric>("tokens");
const ranking = shallowRef<DisplayedRanking>();
const rankingLoading = ref(false);
const rankingError = ref("");
const pageStack = ref<Array<CallLogCursor | undefined>>([undefined]);
const pageIndex = ref(0);
const loading = ref(false);
const error = ref("");
const statsError = ref("");
const facetsError = ref("");
const health = shallowRef<CallLogHealth>();
const selected = ref("");
const detail = shallowRef<CallLogDetail>();
const detailError = ref("");
const detailLoading = ref(false);
const managers = ref(false);
const saving = ref(false);
const exporting = ref(false);
const managementError = ref("");
const draft = ref<CallLogSettings>({ enabled: true, retentionDays: 30 });
let listVersion = 0;
let detailVersion = 0;
let statsVersion = 0;
let rankingVersion = 0;
const listNotice = computed(
  () => (snapshot.value || tab.value !== "logs") && error.value
);
const rows = computed(() => snapshot.value?.page.rows ?? []);
const safeMessage = (value: unknown, fallback: string) => {
  const e = value as { code?: string; message?: string };
  if (e?.code === "METHOD_NOT_IMPLEMENTED")
    return "当前后台尚未提供此功能，请重启应用后再试";
  if (e?.code === "PROTOCOL_VERSION_MISMATCH")
    return "应用与后台版本不一致，请重启应用后再试";
  return /^(CALL_LOG_|EXPORT_)/.test(e?.code ?? "") && e.message
    ? e.message
    : fallback;
};
function desired(): CallLogFilter | undefined {
  const now = Date.now();
  const selected = time.value;
  const range =
    selected.preset === "custom"
      ? selected.range
      : [now - (selected.preset === "24h" ? 1 : 7) * 86_400_000, now + 1];
  if (!range || range[1] <= range[0]) return;
  return {
    from: range[0],
    to: range[1],
    sourceKind: source.value === "all" ? undefined : source.value,
    toolId: tool.value || undefined,
    modelId: model.value || undefined,
    profileId: channel.value || undefined,
    status: status.value || undefined,
    purpose: purpose.value || undefined,
  };
}
const filterIdentity = ({ from, to, ...f }: CallLogFilter) =>
  JSON.stringify([to - from, f]);
function closeDetail() {
  ++detailVersion;
  selected.value = detailError.value = "";
  detail.value = undefined;
  detailLoading.value = false;
}
const drawer = computed({
  get: () => !!selected.value && !inline.value,
  set: (open) => {
    if (!open) closeDetail();
  },
});
async function loadHealth() {
  try {
    health.value = await bridge.call<CallLogHealth>(
      "callLogs.getSettings",
      null
    );
  } catch {
    /* Query UI carries the connection error. */
  }
}
async function loadStats(current = snapshot.value) {
  if (!current) return;
  const version = ++statsVersion;
  statsError.value = "";
  try {
    const result = await bridge.call<CallLogStats>("callLogs.stats", {
      filter: current.filter,
      upperId: current.page.upperId,
    });
    if (version === statsVersion) stats.value = result;
  } catch (failure) {
    if (version === statsVersion)
      statsError.value = safeMessage(failure, "暂时无法读取统计，请重试");
  }
}
async function loadRankings() {
  const current = snapshot.value;
  if (!current) return;
  const version = ++rankingVersion;
  rankingLoading.value = true;
  rankingError.value = "";
  try {
    const query: CallLogRankingQuery = {
      filter: current.filter,
      upperId: current.page.upperId,
      dimension: rankingDimension.value,
      metric: rankingMetric.value,
    };
    const result = await bridge.call<CallLogRanking>(
      "callLogs.rankings",
      query
    );
    if (version === rankingVersion)
      ranking.value = {
        ...result,
        dimension: query.dimension,
        metric: query.metric,
      };
  } catch (failure) {
    if (version === rankingVersion) {
      ranking.value = undefined;
      rankingError.value = safeMessage(failure, "暂时无法读取排行榜，请重试");
    }
  } finally {
    if (version === rankingVersion) rankingLoading.value = false;
  }
}
watch(
  [tab, () => snapshot.value?.filter, rankingDimension, rankingMetric],
  ([view, filter]) => {
    if (!filter) ranking.value = undefined;
    if (view === "rankings" && filter) void loadRankings();
    else {
      ++rankingVersion;
      rankingLoading.value = false;
      rankingError.value = "";
    }
  }
);
async function loadFacets(current: NonNullable<typeof snapshot.value>) {
  try {
    const options = await bridge.call<CallLogFacets>("callLogs.facets", {
      filter: current.filter,
      upperId: current.page.upperId,
    });
    if (snapshot.value?.filter === current.filter) facets.value = options;
  } catch (failure) {
    if (snapshot.value?.filter === current.filter)
      facetsError.value = safeMessage(failure, "暂时无法读取筛选选项，请重试");
  }
}
async function refresh(exact?: CallLogFilter) {
  const filter = exact ?? desired();
  if (!filter) return;
  if (tab.value === "speed") {
    ++listVersion;
    loading.value = false;
    speedRange.value = { from: filter.from, to: filter.to };
    void loadHealth();
    return;
  }
  const previous = snapshot.value?.filter;
  const same =
    previous &&
    filterIdentity(previous) === filterIdentity(filter) &&
    (time.value.preset !== "custom" || previous.from === filter.from);
  if (!same) {
    snapshot.value = undefined;
    stats.value = undefined;
    facets.value = undefined;
    closeDetail();
  }
  ++statsVersion;
  facetsError.value = "";
  statsError.value = "";
  const version = ++listVersion;
  loading.value = true;
  error.value = "";
  void loadHealth();
  try {
    const page = await bridge.call<CallLogPage>("callLogs.list", { filter });
    if (version !== listVersion) return;
    snapshot.value = { filter, page };
    pageStack.value = [undefined];
    pageIndex.value = 0;
    reconcileDetails();
    void loadStats();
    void loadFacets(snapshot.value);
  } catch (failure) {
    if (version === listVersion)
      error.value = safeMessage(failure, "暂时无法读取调用日志，请重试");
  } finally {
    if (version === listVersion) loading.value = false;
  }
}
function reconcileDetails() {
  if (
    selected.value &&
    !rows.value.some((row) => row.callId === selected.value)
  )
    closeDetail();
  else if (selected.value) void loadDetail(selected.value);
}
async function paginate(direction: -1 | 1) {
  const current = snapshot.value;
  const index = pageIndex.value + direction;
  if (
    !current ||
    loading.value ||
    index < 0 ||
    (direction === 1 && !current.page.next)
  )
    return;
  const cursor = direction === 1 ? current.page.next : pageStack.value[index];
  const version = ++listVersion;
  loading.value = true;
  error.value = "";
  try {
    const page = await bridge.call<CallLogPage>("callLogs.list", {
      filter: current.filter,
      upperId: current.page.upperId,
      cursor,
    });
    if (version !== listVersion) return;
    if (direction === 1) pageStack.value[index] = cursor;
    pageIndex.value = index;
    snapshot.value = { ...current, page };
    reconcileDetails();
  } catch (failure) {
    if (version === listVersion)
      error.value = safeMessage(failure, "暂时无法翻页，请重试");
  } finally {
    if (version === listVersion) loading.value = false;
  }
}
async function loadDetail(id: string) {
  const version = ++detailVersion;
  detailLoading.value = true;
  detailError.value = "";
  try {
    const result = await bridge.call<CallLogDetail | null>("callLogs.get", {
      callId: id,
    });
    if (version !== detailVersion) return;
    detail.value = result ?? undefined;
    if (!result) detailError.value = "记录已被清理，请刷新列表";
  } catch (failure) {
    if (version === detailVersion)
      detailError.value = safeMessage(failure, "暂时无法读取这条记录");
  } finally {
    if (version === detailVersion) detailLoading.value = false;
  }
}
function select(row: CallRecord) {
  if (selected.value !== row.callId) detail.value = undefined;
  selected.value = row.callId;
  void loadDetail(row.callId);
}
function switchView(view: CallLogView) {
  const previous = time.value;
  tab.value = view;
  if (view === "speed" || time.value !== previous) void refresh();
}
function reset() {
  time.value = defaultTime(tab.value);
  source.value = "business";
  tool.value = model.value = channel.value = status.value = purpose.value = "";
  void refresh();
}
function drill(update: Partial<CallLogFilter>) {
  const current = snapshot.value?.filter;
  if (!current) return;
  const selectedTime = time.value;
  tab.value = "logs";
  time.value =
    update.from !== undefined && update.to !== undefined
      ? { preset: "custom", range: [update.from, update.to] }
      : selectedTime;
  if (update.toolId !== undefined) tool.value = update.toolId;
  if (update.modelId !== undefined) model.value = update.modelId;
  if (update.profileId !== undefined) channel.value = update.profileId;
  if (update.status !== undefined) status.value = update.status;
  void refresh({ ...current, ...update });
}
function changeTime(preset: TimeSelection["preset"]) {
  if (preset === "custom") {
    const initial =
      (tab.value === "speed" ? speedRange.value : snapshot.value?.filter) ??
      desired();
    if (initial) time.value = { preset, range: [initial.from, initial.to] };
  } else {
    time.value = { preset };
    void refresh();
  }
}
function setCustom(value: unknown) {
  if (!Array.isArray(value) || value.length !== 2) return;
  time.value = {
    preset: "custom",
    range: [Number(value[0]), Number(value[1])],
  };
  void refresh();
}
async function openManager() {
  await loadHealth();
  if (health.value) draft.value = { ...health.value.settings };
  managementError.value = "";
  managers.value = true;
}
async function saveSettings() {
  saving.value = true;
  managementError.value = "";
  try {
    health.value = await bridge.call<CallLogHealth>("callLogs.updateSettings", {
      ...draft.value,
    });
    managers.value = false;
    void refresh();
  } catch (failure) {
    managementError.value = safeMessage(
      failure,
      "保存失败，请检查应用数据目录后重试"
    );
  } finally {
    saving.value = false;
  }
}
const clearRange = computed(() =>
  tab.value === "speed" ? speedRange.value : snapshot.value?.filter
);
async function clearLogs(all: boolean) {
  const current = clearRange.value;
  if (!all && !current) return;
  try {
    await ElMessageBox.confirm(
      `清理${all ? "全部历史" : "当前时间范围内的历史"}？将清理已结束的调用和速度统计任务。`,
      "清理日志",
      { type: "warning", lockScroll: false, confirmButtonText: "清理" }
    );
  } catch {
    return;
  }
  saving.value = true;
  managementError.value = "";
  try {
    const range =
      all || !current ? undefined : { from: current.from, to: current.to };
    await bridge.call<{ deleted: number }>("callLogs.clear", { range });
    customMessage.success("已清理所选范围的历史记录");
    managers.value = false;
    void refresh();
  } catch (failure) {
    managementError.value = safeMessage(failure, "清理失败，请重试");
  } finally {
    saving.value = false;
  }
}
async function exportLogs(format: "csv" | "json", callId?: string) {
  const current = snapshot.value;
  if ((!current && !callId) || exporting.value) return;
  exporting.value = true;
  try {
    const destination = await showSaveDialog({
      defaultPath: `ai-call-${callId ?? new Date().toISOString().slice(0, 10)}.${format}`,
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    });
    if (!destination) return;
    const { count } = await bridge.call<{ count: number }>(
      "callLogs.export",
      {
        destination,
        format,
        ...(callId
          ? { callId }
          : { filter: current!.filter, upperId: current!.page.upperId }),
      },
      120_000
    );
    customMessage.success(`已导出 ${count} 条调用`);
  } catch (failure) {
    errorHandler.error(
      failure,
      safeMessage(failure, "导出失败，请检查保存目录后重试")
    );
  } finally {
    exporting.value = false;
  }
}
async function openSource() {
  const ctx = detail.value?.call.context;
  if (!ctx?.sessionId) return;
  try {
    const session = await backendSessionsClient.get(ctx.sessionId);
    if (!session) {
      customMessage.warning("来源会话已删除");
      return;
    }
    const target = {
      sessionId: ctx.sessionId,
      nodeId:
        ctx.nodeId && session.detail.nodes[ctx.nodeId] ? ctx.nodeId : undefined,
    };
    const chat = [...detached.detachedWindows.value.values()].find(
      (window) =>
        window.type === "tool" &&
        (window.id === "llmChat" || window.id === "llm-chat")
    );
    if (!chat && getCurrentWebviewWindow().label === "main") {
      tools.openTool("/llm-chat");
      await router.push({ path: "/llm-chat", query: target });
      return;
    }
    const label = chat?.label ?? "main";
    await emitTo(label, "open-chat-call-source", target);
    const destination = await WebviewWindow.getByLabel(label);
    await destination?.show();
    await destination?.setFocus();
  } catch (failure) {
    errorHandler.error(failure, "无法打开来源会话，请稍后重试");
  }
}
onMounted(() => void refresh());
</script>
<template>
  <main ref="root" class="call-log">
    <header class="toolbar">
      <nav aria-label="日志视图">
        <button
          :class="{ active: tab === 'logs' }"
          :aria-pressed="tab === 'logs'"
          @click="switchView('logs')"
        >
          使用日志</button
        ><button
          :class="{ active: tab === 'dashboard' }"
          :aria-pressed="tab === 'dashboard'"
          @click="switchView('dashboard')"
        >
          数据看板
        </button>
        <button
          :class="{ active: tab === 'rankings' }"
          :aria-pressed="tab === 'rankings'"
          @click="switchView('rankings')"
        >
          排行榜
        </button>
        <button
          :class="{ active: tab === 'speed' }"
          :aria-pressed="tab === 'speed'"
          @click="switchView('speed')"
        >
          速度统计
        </button>
      </nav>
      <div class="toolbar-actions">
        <el-button size="small" :loading="loading" @click="refresh()"
          ><RefreshCw :size="14" />刷新</el-button
        >
        <el-dropdown
          v-if="tab !== 'speed'"
          trigger="click"
          :disabled="!snapshot || loading || !!error || exporting"
          @command="(format: 'csv' | 'json') => exportLogs(format)"
        >
          <el-button
            size="small"
            :disabled="!snapshot || loading || !!error"
            :loading="exporting"
            ><ArrowDownToLine :size="14" />导出记录</el-button
          >
          <template #dropdown
            ><el-dropdown-menu
              ><el-dropdown-item command="csv">摘要 CSV</el-dropdown-item
              ><el-dropdown-item command="json"
                >详细 JSON</el-dropdown-item
              ></el-dropdown-menu
            ></template
          > </el-dropdown
        ><el-button size="small" @click="openManager"
          ><Settings2 :size="14" />日志管理</el-button
        >
      </div>
    </header>
    <div class="filters">
      <label
        >时间范围<el-select
          :model-value="time.preset"
          size="small"
          aria-label="时间范围"
          @change="changeTime"
          ><el-option label="最近 24 小时" value="24h" /><el-option
            label="最近 7 天"
            value="7d" /><el-option
            label="自定义范围"
            value="custom" /></el-select
      ></label>
      <label v-if="time.preset === 'custom'" class="dates"
        >起止时间<el-date-picker
          :model-value="[String(time.range[0]), String(time.range[1])]"
          type="datetimerange"
          value-format="x"
          range-separator="至"
          start-placeholder="开始时间"
          end-placeholder="结束时间"
          size="small"
          :clearable="false"
          @change="setCustom"
      /></label>
      <template v-if="tab !== 'speed'">
        <label
          >来源类别<el-select
            v-model="source"
            size="small"
            aria-label="来源类别"
            @change="
              () => {
                tool = model = channel = purpose = '';
                refresh();
              }
            "
            ><el-option label="业务调用" value="business" /><el-option
              label="诊断探测"
              value="diagnostic" /><el-option
              label="全部来源"
              value="all" /></el-select
        ></label>
        <label
          >来源工具<el-select
            v-model="tool"
            size="small"
            aria-label="来源工具"
            filterable
            clearable
            placeholder="全部工具"
            @change="refresh()"
            ><el-option
              v-for="item in facets?.tools"
              :key="item.id"
              :value="item.id"
              :label="toolLabel(item.id)" /></el-select
        ></label>
        <label
          >请求模型<el-select
            v-model="model"
            size="small"
            aria-label="请求模型"
            filterable
            clearable
            placeholder="全部模型"
            @change="refresh()"
            ><el-option
              v-for="item in facets?.models"
              :key="item.id"
              :value="item.id"
              :label="item.label ?? item.id" /></el-select
        ></label>
        <label
          >实际渠道<el-select
            v-model="channel"
            size="small"
            aria-label="实际渠道"
            filterable
            clearable
            placeholder="全部渠道"
            @change="refresh()"
            ><el-option
              v-for="item in facets?.channels"
              :key="item.id"
              :value="item.id"
              :label="item.label ?? item.id" /></el-select
        ></label>
        <label
          >状态<el-select
            v-model="status"
            size="small"
            aria-label="状态"
            clearable
            placeholder="全部状态"
            @change="refresh()"
            ><el-option
              v-for="item in callStatuses"
              :key="item"
              :value="item"
              :label="statusLabels[item]" /></el-select
        ></label>
        <label
          >用途<el-select
            v-model="purpose"
            size="small"
            aria-label="用途"
            filterable
            clearable
            placeholder="全部用途"
            @change="refresh()"
            ><el-option
              v-for="item in facets?.purposes"
              :key="item"
              :value="item"
              :label="purposeLabel(item)" /></el-select
        ></label>
      </template>
      <el-button class="reset" size="small" text @click="reset"
        >重置筛选</el-button
      >
    </div>
    <div
      v-if="
        (tab !== 'speed' && (listNotice || facetsError)) ||
        health?.saveWarning ||
        health?.settings.enabled === false
      "
      class="notices"
      aria-live="polite"
    >
      <div
        v-if="tab !== 'speed' && (listNotice || facetsError)"
        class="notice danger aio-callout aio-callout--warning aio-callout--compact"
      >
        {{ listNotice || facetsError }}
        <el-button size="small" @click="refresh()">重试</el-button>
      </div>
      <div
        v-if="health?.saveWarning"
        class="notice danger aio-callout aio-callout--warning aio-callout--compact"
      >
        日志保存异常，请检查应用数据目录权限和剩余空间。
        <el-button size="small" @click="refresh()">重试</el-button>
      </div>
      <div
        v-if="health?.settings.enabled === false"
        class="notice aio-callout aio-callout--warning aio-callout--compact"
      >
        日志采集已关闭。
        <el-button size="small" @click="openManager">日志管理</el-button>
      </div>
    </div>
    <CallLogSpeed
      v-if="tab === 'speed'"
      :range="speedRange"
      :range-key="speedRangeKey"
    />
    <div v-else-if="tab === 'dashboard'" class="dashboard-scroll">
      <div
        v-if="statsError"
        class="notice danger aio-callout aio-callout--warning aio-callout--compact"
      >
        {{ statsError }}
        <el-button size="small" @click="loadStats()">重试</el-button>
      </div>
      <CallLogDashboard
        :stats="stats"
        :channel-filtered="!!channel"
        @logs="switchView('logs')"
        @status="(status) => drill({ status })"
        @time="(from, to) => drill({ from, to })"
        @group="(key, value) => drill({ [key]: value })"
      />
    </div>
    <div v-else-if="tab === 'rankings'" class="dashboard-scroll">
      <div
        v-if="rankingError"
        class="notice danger aio-callout aio-callout--warning aio-callout--compact"
      >
        {{ rankingError }}
        <el-button size="small" @click="loadRankings()">重试</el-button>
      </div>
      <CallLogRankings
        v-model:dimension="rankingDimension"
        v-model:metric="rankingMetric"
        :ranking="ranking"
        :loading="rankingLoading || loading"
        @group="(key, id) => drill({ [key]: id })"
      />
    </div>
    <div v-else class="workspace" :class="{ inline }">
      <section class="list-pane" aria-label="使用日志" :aria-busy="loading">
        <div class="pane-heading">
          <h2>调用记录</h2>
          <span v-if="loading || snapshot">{{
            loading
              ? "正在读取…"
              : `第 ${pageIndex + 1} 页 · 本页 ${rows.length} 条`
          }}</span>
        </div>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">开始时间</th>
                <th scope="col">来源 / 用途</th>
                <th scope="col">模型</th>
                <th scope="col">状态</th>
                <th scope="col">耗时</th>
                <th scope="col" class="secondary">输入 / 输出</th>
                <th scope="col" class="secondary">尝试</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in rows"
                :key="row.callId"
                :class="{ current: selected === row.callId }"
                @click="select(row)"
              >
                <td>
                  <button
                    class="row-link"
                    :aria-current="selected === row.callId ? 'true' : undefined"
                    @click.stop="select(row)"
                  >
                    {{ stamp(row.startedAt) }}
                  </button>
                </td>
                <td>
                  <span>{{ toolLabel(row.context.toolId) }}</span
                  ><small>{{
                    purposeLabel(row.context.purpose, row.operation)
                  }}</small>
                </td>
                <td>
                  <span :title="row.requested.modelId">{{
                    row.requested.modelName ?? row.requested.modelId ?? "—"
                  }}</span
                  ><small
                    v-if="
                      row.status === 'succeeded' &&
                      row.lastTarget?.modelId &&
                      (row.lastTarget.modelId !== row.requested.modelId ||
                        row.lastTarget.profileId !== row.requested.profileId)
                    "
                    >→
                    {{
                      row.lastTarget.modelName ?? row.lastTarget.modelId
                    }}</small
                  >
                </td>
                <td>
                  <span class="state" :class="row.status">{{
                    statusLabels[row.status]
                  }}</span>
                </td>
                <td>{{ duration(row.durationMs) }}</td>
                <td class="secondary">
                  {{
                    row.usage?.input == null && row.usage?.output == null
                      ? "未报告"
                      : `${number(row.usage?.input)} / ${number(row.usage?.output)}`
                  }}
                  <small v-if="cacheUsage(row.usage)">{{
                    cacheUsage(row.usage)
                  }}</small>
                </td>
                <td class="secondary">
                  <button
                    class="row-link"
                    :aria-label="`查看 ${row.attemptCount} 次渠道尝试`"
                    @click.stop="select(row)"
                  >
                    {{ row.attemptCount }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
          <div v-if="!rows.length" class="empty">
            <template v-if="error && !snapshot && !loading">
              <CircleAlert :size="22" class="danger" />
              <strong role="status">{{ error }}</strong>
              <el-button size="small" text @click="refresh()">重试</el-button>
            </template>
            <template v-else>
              <ListFilter :size="24" />
              <strong>{{
                loading ? "正在读取调用记录" : "此范围暂无记录"
              }}</strong>
              <el-button v-if="!loading" size="small" text @click="reset"
                >重置筛选</el-button
              >
            </template>
          </div>
        </div>
        <footer class="pagination">
          <el-button
            size="small"
            :disabled="loading || pageIndex === 0"
            @click="paginate(-1)"
            ><ChevronLeft :size="15" />上一页</el-button
          ><el-button
            size="small"
            :disabled="loading || !snapshot?.page.next"
            @click="paginate(1)"
            >下一页<ChevronRight :size="15"
          /></el-button>
        </footer>
      </section>
      <aside v-if="inline" class="detail-pane" aria-label="调用详情">
        <div class="pane-heading">
          <h2>调用详情</h2>
          <button
            v-if="selected"
            class="row-link"
            aria-label="关闭调用详情"
            @click="closeDetail"
          >
            <X :size="15" />
          </button>
        </div>
        <CallLogDetails
          class="detail-scroll"
          :detail="detail"
          :exporting="exporting"
          @export="(id) => exportLogs('json', id)"
          :loading="detailLoading"
          :error="detailError"
          @retry="loadDetail(selected)"
          @source="openSource"
        />
      </aside>
      <el-drawer
        v-else-if="pageActive && width > 0"
        v-model="drawer"
        append-to-body
        title="调用详情"
        size="min(440px, 95%)"
        destroy-on-close
        ><CallLogDetails
          :detail="detail"
          :exporting="exporting"
          @export="(id) => exportLogs('json', id)"
          :loading="detailLoading"
          :error="detailError"
          @retry="loadDetail(selected)"
          @source="openSource"
      /></el-drawer>
    </div>
    <BaseDialog
      v-model="managers"
      title="日志管理"
      width="460px"
      append-to-body
    >
      <div class="management">
        <div class="setting">
          <span
            ><b>采集调用摘要</b
            ><small>关闭后，历史仍可查看和导出。</small></span
          ><el-switch v-model="draft.enabled" aria-label="采集调用摘要" />
        </div>
        <div class="setting">
          <span><b>保留时间</b><small>按调用开始时间清理过期记录。</small></span
          ><el-select
            v-model="draft.retentionDays"
            size="small"
            aria-label="保留时间"
            style="width: 108px"
            ><el-option
              v-for="days in retentionDays"
              :key="days"
              :value="days"
              :label="`${days} 天`"
          /></el-select>
        </div>
        <div class="setting cleanup">
          <span
            ><b>清理历史</b><small>可按当前时间范围或清理全部。</small></span
          >
          <div>
            <el-button
              size="small"
              :disabled="saving || !clearRange"
              @click="clearLogs(false)"
              >清理当前范围</el-button
            ><el-button
              size="small"
              type="danger"
              plain
              :disabled="saving"
              @click="clearLogs(true)"
              >清理全部</el-button
            >
          </div>
        </div>
        <p v-if="managementError" class="danger" role="alert">
          {{ managementError }}
        </p>
      </div>
      <template #footer
        ><el-button @click="managers = false">取消</el-button
        ><el-button type="primary" :loading="saving" @click="saveSettings"
          >保存</el-button
        ></template
      >
    </BaseDialog>
  </main>
</template>
<style scoped>
.call-log {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  color: var(--el-text-color-primary);
  background: transparent;
  container-type: inline-size;
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: space-between;
  align-items: center;
  padding: 9px 12px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
  background: transparent;
}
.toolbar nav,
.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.toolbar-actions {
  padding-bottom: 7px;
}
.toolbar-actions :deep(.el-button) {
  margin: 0;
}
.toolbar-actions :deep(.el-button > span) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.toolbar nav button {
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--el-text-color-secondary);
  padding: 8px 10px 10px;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
}
.toolbar nav button.active {
  color: var(--el-color-primary);
  border-bottom-color: var(--el-color-primary);
  font-weight: 650;
}
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: flex-end;
  padding: 10px 12px;
  background: transparent;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.filters label {
  display: grid;
  gap: 3px;
  font-size: 11px;
  color: var(--el-text-color-secondary);
  width: clamp(95px, 11.4cqw, 150px);
}
.filters .dates {
  width: min(100%, 350px);
}
.filters .dates :deep(.el-date-editor) {
  max-width: 100%;
}
.filters .reset {
  margin-left: auto;
}
.notices {
  display: grid;
  gap: 4px;
  padding: 8px 12px 0;
}
.notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;

  font-size: 12px;
}
.notice.danger {
  color: var(--text-color);
  --aio-callout-tone: var(--error-color);
}
.danger {
  color: var(--el-color-danger);
}
.dashboard-scroll {
  overflow: auto;
  padding: 10px 12px 16px;
}
.dashboard-scroll > .notice {
  margin-bottom: 8px;
}
.workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 10px 12px 12px;
}
.workspace.inline {
  grid-template-columns: minmax(0, 1fr) minmax(295px, 31%);
}
.list-pane,
.detail-pane {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  min-width: 0;
  min-height: 0;
  background: rgba(var(--card-bg-rgb), var(--card-opacity));
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.pane-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-shrink: 0;
  min-height: 37px;
  padding: 0 12px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.pane-heading h2 {
  margin: 0;
  font-size: 13px;
}
.pane-heading span {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}
.table-scroll,
.detail-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
table {
  border-collapse: separate;
  border-spacing: 0;
  width: 100%;
  text-align: left;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
th,
td {
  padding: 8px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  vertical-align: middle;
}
th:first-child,
td:first-child {
  padding-left: 12px;
}
th {
  position: sticky;
  top: 0;
  background: rgba(var(--card-bg-rgb), var(--card-opacity));
  backdrop-filter: blur(var(--ui-blur));
  color: var(--el-text-color-secondary);
  font-weight: 600;
  white-space: nowrap;
}
td {
  max-width: 190px;
  overflow-wrap: anywhere;
}
td:first-child,
td:nth-child(4),
td:nth-child(5),
td:last-child {
  white-space: nowrap;
}
td small {
  display: block;
  color: var(--el-text-color-secondary);
  margin-top: 2px;
}
tbody tr {
  cursor: pointer;
}
tbody tr:hover,
tbody tr.current {
  background: rgba(var(--primary-rgb), calc(var(--card-opacity) * 0.14));
}
.row-link {
  display: inline-flex;
  align-items: center;
  padding: 1px;
  background: none;
  border: 0;
  color: var(--el-color-primary);
  cursor: pointer;
  font: inherit;
}
.state {
  padding: 2px 5px;
  border-radius: 4px;
  display: inline-block;
  background: rgba(var(--text-color-rgb), calc(var(--card-opacity) * 0.07));
}
.state.succeeded {
  color: var(--el-color-success);
  background: rgba(
    var(--el-color-success-rgb),
    calc(var(--card-opacity) * 0.12)
  );
}
.state.failed {
  color: var(--el-color-danger);
  background: rgba(
    var(--el-color-danger-rgb),
    calc(var(--card-opacity) * 0.12)
  );
}
.state.running {
  color: var(--el-color-primary);
}
.state.interrupted {
  color: var(--el-color-warning);
}
.empty {
  text-align: center;
  display: grid;
  justify-items: center;
  align-content: center;
  gap: 8px;
  min-height: 175px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.empty strong {
  color: var(--el-text-color-primary);
  font-weight: 550;
}
.pagination {
  display: flex;
  justify-content: flex-end;
  padding: 7px 10px;
  border-top: 1px solid var(--el-border-color-lighter);
}
.management {
  display: grid;
  gap: 13px;
  font-size: 13px;
}
.setting {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.setting small {
  display: block;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
}
@container (max-width:680px) {
  th.secondary,
  td.secondary {
    display: none;
  }
}
@container (max-width:490px) {
  .filters label {
    width: calc((100% - 16px) / 3);
  }
  .filters .dates {
    width: 100%;
  }
  th,
  td {
    padding: 6px 4px;
  }
  .toolbar nav button {
    padding-inline: 5px;
  }
}
</style>
