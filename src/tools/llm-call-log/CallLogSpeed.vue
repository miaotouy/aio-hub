<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { ArrowLeft, ChevronDown, ChevronRight, Cpu } from "lucide-vue-next";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import { useCallLogIcons } from "./useCallLogIcons";
import { backgroundJsRuntimeBridge as bridge } from "@/services/background-js-runtime-bridge";
import {
  speedReadings,
  type SpeedDetail,
  type SpeedMetrics,
  type SpeedOverview,
  type SpeedSelection,
} from "@/shared/runtime/speed-statistics";
import {
  duration,
  number,
  purposeLabel,
  stamp,
  statusLabels,
  toolLabel,
} from "./labels";

const props = defineProps<{
  range?: { from: number; to: number };
  rangeKey: string;
}>();
const { modelIcon } = useCallLogIcons();
const mode = ref<"models" | "sources">("models");
const expanded = ref("");
const overview = shallowRef<SpeedOverview>();
const selection = shallowRef<SpeedSelection>();
const detail = shallowRef<SpeedDetail>();
const source = shallowRef<{ key: string; title: string }>();
const heading = ref("");
const loading = ref(false);
const reading = ref(false);
const error = ref("");
const detailError = ref("");
let overviewVersion = 0;
let detailVersion = 0;

function close() {
  ++detailVersion;
  selection.value = undefined;
  source.value = undefined;
  detail.value = undefined;
  detailError.value = "";
  reading.value = false;
}
function switchMode(next: typeof mode.value) {
  if (next === mode.value) return;
  mode.value = next;
  close();
}
async function refresh() {
  const range = props.range;
  if (!range) return;
  const version = ++overviewVersion;
  loading.value = true;
  error.value = "";
  try {
    const result = await bridge.call<SpeedOverview>("callLogs.speedOverview", {
      range,
    });
    if (version !== overviewVersion) return;
    overview.value = result;
    if (selection.value) void open(selection.value, heading.value);
  } catch {
    if (version === overviewVersion)
      error.value = "暂时无法读取速度统计，请重试";
  } finally {
    if (version === overviewVersion) loading.value = false;
  }
}
async function open(next: SpeedSelection, title: string) {
  if (!props.range) return;
  const version = ++detailVersion;
  heading.value = title;
  selection.value = next;
  detail.value = undefined;
  detailError.value = "";
  reading.value = true;
  if (next.kind === "source") source.value = { key: next.source, title };
  try {
    const result = await bridge.call<SpeedDetail>("callLogs.speedDetail", {
      range: props.range,
      selection: next,
    });
    if (version !== detailVersion) return;
    detail.value = result;
    if (!result) detailError.value = "这条任务已清理或不在当前时间范围内";
  } catch {
    if (version === detailVersion)
      detailError.value = "暂时无法读取明细，请重试";
  } finally {
    if (version === detailVersion) reading.value = false;
  }
}
function back() {
  if (selection.value?.kind === "task" && source.value) {
    void open({ kind: "source", source: source.value.key }, source.value.title);
  } else close();
}
watch(
  () => [props.range, props.rangeKey] as const,
  ([, key], previous) => {
    if (key !== previous?.[1]) {
      close();
      overview.value = undefined;
    }
    void refresh();
  },
  { immediate: true }
);

const rateNumber = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const rate = (value: number | null) =>
  value === null ? "—" : `${rateNumber.format(value)} tok/s`;
const metrics = (row: SpeedMetrics) => [
  { value: duration(row.firstOutput.median), count: row.firstOutput.samples },
  { value: rate(row.generation.median), count: row.generation.samples },
  {
    value: rate(row.requestRate?.median ?? null),
    count: row.requestRate?.samples ?? 0,
  },
  { value: duration(row.duration.median), count: row.duration.samples },
];
const isVcp = (provider?: string) => provider === "vcp";
const recentCalls = computed(() =>
  detail.value?.kind === "channel"
    ? detail.value.calls.map((call) => ({
        ...call,
        readings: speedReadings(call.attempt),
      }))
    : []
);
const steps = computed(() => {
  if (detail.value?.kind !== "task") return [];
  const { task, calls, tools } = detail.value;
  const rows = [
    ...calls.map((call) => ({
      id: call.id,
      label: isVcp(call.attempt.target.providerType)
        ? "VCP 渠道调用"
        : purposeLabel(call.purpose),
      status: call.attempt.status,
      offset: call.attempt.speed!.offsetMs,
      elapsed: call.attempt.durationMs ?? 0,
      model: call.attempt.target.modelName ?? call.attempt.target.modelId,
      channel: call.attempt.target.profileName ?? call.attempt.target.profileId,
      agent: call.agentName,
      retry: call.attempt.retryAction === "retry",
      kind: "call",
    })),
    ...tools.map((tool) => ({
      id: tool.id,
      label: tool.name,
      status: tool.status,
      offset: tool.offsetMs,
      elapsed: tool.durationMs,
      model: undefined,
      channel: undefined,
      agent: undefined,
      retry: false,
      kind: "tool",
    })),
  ];
  const scale = rows.reduce(
    (max, step) => Math.max(max, step.offset + step.elapsed),
    Math.max(task.durationMs ?? 0, 1)
  );
  return rows
    .sort((a, b) => a.offset - b.offset)
    .map((step) => ({
      ...step,
      bar: {
        left: `${(step.offset / scale) * 100}%`,
        width: `${(step.elapsed / scale) * 100}%`,
      },
    }));
});
</script>

<template>
  <section
    class="speed-view"
    aria-label="速度统计"
    :aria-busy="loading || reading"
  >
    <div class="view-heading">
      <nav aria-label="统计维度">
        <button :aria-pressed="mode === 'models'" @click="switchMode('models')">
          按模型
        </button>
        <button
          :aria-pressed="mode === 'sources'"
          @click="switchMode('sources')"
        >
          按来源
        </button>
      </nav>
      <span v-if="loading" role="status">正在读取…</span>
      <span v-else>{{
        mode === "models" ? "成功调用 · 中位数" : "任务总耗时 · 中位数"
      }}</span>
    </div>
    <p v-if="mode === 'models' && !selection" class="metric-guide">
      请求均速按输出 Token ÷
      总耗时计算，覆盖流式与非流式请求；首次输出等待和生成速度取自流式响应。
    </p>
    <p v-if="error" class="notice" role="alert">
      {{ error }} <el-button size="small" @click="refresh">重试</el-button>
    </p>
    <template v-if="!selection">
      <div v-if="mode === 'models'" class="table-wrap">
        <table aria-label="模型速度">
          <thead>
            <tr>
              <th>模型 / 实际渠道</th>
              <th>首次输出等待</th>
              <th>流式生成速度</th>
              <th>请求均速<small>含等待</small></th>
              <th>单次调用耗时</th>
              <th>成功调用</th>
            </tr>
          </thead>
          <tbody v-for="model in overview?.models" :key="model.key">
            <tr>
              <th scope="row">
                <button
                  class="entry"
                  :aria-expanded="expanded === model.key"
                  @click="expanded = expanded === model.key ? '' : model.key"
                >
                  <ChevronDown
                    v-if="expanded === model.key"
                    :size="15"
                  /><ChevronRight v-else :size="15" />
                  <DynamicIcon
                    v-if="modelIcon(model.target)"
                    :src="modelIcon(model.target)"
                    class="model-icon"
                  />
                  <Cpu v-else :size="20" class="model-icon" />
                  <span class="model-name"
                    >{{ model.name
                    }}<small v-if="model.channelHint">{{
                      model.channelHint
                    }}</small></span
                  >
                </button>
              </th>
              <td v-for="(item, i) in metrics(model)" :key="i">
                <span class="metric-value">{{ item.value }}</span
                ><small v-if="item.count">{{ number(item.count) }} 样本</small
                ><small v-else>暂无样本</small>
              </td>
              <td>{{ number(model.samples) }}</td>
            </tr>
            <template v-if="expanded === model.key">
              <tr
                v-for="channel in model.channels"
                :key="channel.key"
                class="channel-row"
              >
                <th scope="row">
                  <button
                    class="entry link"
                    @click="
                      open(
                        {
                          kind: 'channel',
                          model: model.key,
                          channel: channel.key,
                        },
                        `${model.name} · ${channel.name}`
                      )
                    "
                  >
                    {{ channel.name }}
                    <small
                      v-if="
                        channel.routeModel && channel.routeModel !== model.name
                      "
                      >{{ channel.routeModel }}</small
                    >
                  </button>
                </th>
                <td v-for="(item, i) in metrics(channel)" :key="i">
                  <span class="metric-value">{{ item.value }}</span
                  ><small v-if="item.count">{{ number(item.count) }} 样本</small
                  ><small v-else>暂无样本</small>
                </td>
                <td>{{ number(channel.samples) }}</td>
              </tr>
            </template>
          </tbody>
        </table>
        <p v-if="!loading && !error && !overview?.models.length" class="empty">
          这段时间还没有成功的对话调用
        </p>
      </div>
      <div v-else class="table-wrap">
        <table aria-label="来源速度">
          <thead>
            <tr>
              <th>智能体 / 模块</th>
              <th>任务总耗时</th>
              <th>每任务调用次数 · 中位数</th>
              <th>任务数</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in overview?.sources" :key="item.key">
              <th scope="row">
                <button
                  class="entry link"
                  @click="
                    open(
                      { kind: 'source', source: item.key },
                      item.agentName ?? toolLabel(item.moduleId)
                    )
                  "
                >
                  {{ item.agentName ?? toolLabel(item.moduleId) }}
                </button>
              </th>
              <td>
                {{ duration(item.duration.median) }}
                <small>{{ number(item.duration.samples) }} 样本</small>
              </td>
              <td>
                {{ number(item.calls.median) }}
                <small>{{ number(item.calls.samples) }} 样本</small>
              </td>
              <td>{{ number(item.tasks) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="!loading && !error && !overview?.sources.length" class="empty">
          这段时间还没有记录到对话任务
        </p>
      </div>
    </template>
    <section v-else class="details">
      <header>
        <el-button size="small" @click="back"
          ><ArrowLeft :size="14" />返回</el-button
        >
        <h2>{{ heading }}</h2>
      </header>
      <p v-if="reading" class="empty" role="status">正在读取明细…</p>
      <p v-if="detailError" class="notice" role="alert">
        {{ detailError }}
        <el-button size="small" @click="open(selection, heading)"
          >重试</el-button
        >
      </p>
      <div v-if="detail?.kind === 'channel'" class="table-wrap">
        <table aria-label="最近调用">
          <thead>
            <tr>
              <th>最近调用</th>
              <th>用途 / 状态</th>
              <th>实际模型</th>
              <th>输入 / 输出 / 缓存命中</th>
              <th>首输出 / 耗时</th>
              <th>生成速度</th>
              <th>请求均速（含等待）</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="call in recentCalls" :key="call.id">
              <td>{{ stamp(call.attempt.startedAt) }}</td>
              <td>
                {{
                  isVcp(call.attempt.target.providerType)
                    ? "VCP 渠道调用"
                    : purposeLabel(call.purpose)
                }}<small
                  >{{ statusLabels[call.attempt.status]
                  }}<template v-if="call.attempt.speed?.reasoningEffort">
                    · 推理档位
                    {{ call.attempt.speed.reasoningEffort }}</template
                  ></small
                >
              </td>
              <td>
                {{
                  call.attempt.target.modelName ??
                  call.attempt.target.modelId ??
                  "—"
                }}
              </td>
              <td>
                {{ number(call.attempt.usage?.input) }} /
                {{ number(call.readings.totalOutput) }} /
                {{ number(call.attempt.usage?.cacheRead) }}
              </td>
              <td>
                {{ duration(call.readings.firstOutputMs) }} /
                {{ duration(call.attempt.durationMs) }}
              </td>
              <td>
                {{ rate(call.readings.generation)
                }}<small v-if="call.readings.exclusion">{{
                  call.readings.exclusion === "short-duration"
                    ? "生成段过短"
                    : "输出量过少"
                }}</small>
              </td>
              <td>{{ rate(call.readings.requestRate) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="!recentCalls.length" class="empty">这段时间没有渠道调用明细</p>
      </div>
      <div v-else-if="detail?.kind === 'source'" class="table-wrap">
        <table aria-label="最近任务">
          <thead>
            <tr>
              <th>最近任务</th>
              <th>模块</th>
              <th>结果</th>
              <th>总耗时</th>
              <th>调用次数</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="task in detail.tasks" :key="task.id">
              <th scope="row">
                <button
                  class="entry link"
                  @click="
                    open(
                      { kind: 'task', id: task.id },
                      `任务 · ${stamp(task.startedAt)}`
                    )
                  "
                >
                  {{ stamp(task.startedAt) }}
                </button>
              </th>
              <td>{{ toolLabel(task.moduleId) }}</td>
              <td>{{ statusLabels[task.status] }}</td>
              <td>{{ duration(task.durationMs) }}</td>
              <td>{{ number(task.calls) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <template v-else-if="detail?.kind === 'task'">
        <p class="task-meta">
          {{ detail.task.agentName ?? toolLabel(detail.task.moduleId) }}
          <template v-if="detail.task.agentName">
            · {{ toolLabel(detail.task.moduleId) }}</template
          >
          · {{ statusLabels[detail.task.status] }} · 总耗时
          {{ duration(detail.task.durationMs) }}
        </p>
        <div class="table-wrap">
          <table aria-label="任务时间线">
            <thead>
              <tr>
                <th>步骤</th>
                <th>执行者</th>
                <th>实际渠道</th>
                <th>模型</th>
                <th>结果</th>
                <th>相对任务起点</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="step in steps" :key="step.id">
                <th scope="row">
                  {{ step.label
                  }}<small v-if="step.kind === 'tool'">工具</small>
                </th>
                <td>{{ step.agent ?? "—" }}</td>
                <td>{{ step.channel ?? "—" }}</td>
                <td>{{ step.model ?? "—" }}</td>
                <td>
                  {{ statusLabels[step.status]
                  }}<small v-if="step.retry">已回退重试</small>
                </td>
                <td class="timeline">
                  {{ duration(step.offset) }} –
                  {{ duration(step.offset + step.elapsed) }}
                  <div class="track" aria-hidden="true">
                    <span :class="step.kind" :style="step.bar"></span>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="!steps.length" class="empty">
            这次任务还没有模型调用或工具记录
          </p>
        </div>
      </template>
    </section>
  </section>
</template>

<style scoped>
.speed-view {
  min-height: 0;
  flex: 1;
  overflow: auto;
  color: var(--el-text-color-primary);
  margin: 10px 12px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: rgba(var(--card-bg-rgb), var(--card-opacity));
  backdrop-filter: blur(var(--ui-blur));
  font-size: 13px;
}
.view-heading,
.details > header {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 10px 14px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.view-heading {
  justify-content: space-between;
  min-height: 40px;
  flex-wrap: wrap;
}
.metric-guide {
  margin: 0;
  padding: 10px 16px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.view-heading > span,
small,
.task-meta {
  color: var(--el-text-color-secondary);
}
.view-heading nav {
  display: flex;
  gap: 4px;
}
.view-heading button,
.entry {
  border: 0;
  color: inherit;
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.view-heading button {
  padding: 5px 10px;
  border-radius: 5px;
}
.view-heading button[aria-pressed="true"],
.entry:hover {
  background: var(--el-fill-color-light);
  color: var(--el-color-primary);
}
.entry {
  display: inline-flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  padding: 4px 6px;
  margin-inline-start: -6px;
  text-align: start;
  border-radius: 4px;
}
.model-icon {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
}
.model-name {
  min-width: 0;
  overflow-wrap: anywhere;
  font-weight: 600;
}
.model-name small {
  margin-top: 4px;
  font-weight: 400;
}
.metric-value {
  font-weight: 600;
}
.entry > svg {
  flex-shrink: 0;
}
.entry.link {
  color: var(--el-color-primary);
}
.table-wrap {
  overflow: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: start;
  font-variant-numeric: tabular-nums;
  font-size: 13px;
}
th,
td {
  text-align: start;
  border-bottom: 1px solid var(--el-border-color-lighter);
  padding: 13px 16px;
  vertical-align: middle;
}
tbody > tr:hover {
  background: rgba(var(--el-color-primary-rgb), 0.05);
}
tbody th {
  font-weight: 500;
}
thead th {
  white-space: nowrap;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  font-weight: 600;
  background: var(--el-fill-color-lighter);
}
small {
  display: block;
  font-size: 11px;
  margin-top: 4px;
  font-weight: 400;
}
.channel-row th {
  padding-inline-start: 52px;
}
.channel-row {
  background: rgba(var(--text-color-rgb), 0.025);
}
.details h2 {
  font-size: 14px;
  margin: 0;
}
.empty,
.notice,
.task-meta {
  padding: 10px 14px;
  margin: 0;
}
.empty {
  color: var(--el-text-color-secondary);
}
.timeline {
  min-width: 150px;
  white-space: nowrap;
}
.track {
  position: relative;
  height: 4px;
  margin-top: 4px;
  background: var(--el-fill-color-light);
  border-radius: 3px;
}
.track span {
  position: absolute;
  min-width: 2px;
  height: 100%;
  background: var(--el-color-primary);
  border-radius: 3px;
}
.track .tool {
  background: var(--el-color-success);
}
</style>
