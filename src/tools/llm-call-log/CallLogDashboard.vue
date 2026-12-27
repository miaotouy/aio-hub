<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import { ArrowUpRight, ChartNoAxesCombined } from "lucide-vue-next";
import {
  callStatuses,
  type CallLogStats,
  type CallStatus,
} from "@/shared/runtime/call-logs";
import CallLogTrend from "./CallLogTrend.vue";
import { duration, number, ratio, statusLabels, toolLabel } from "./labels";

const props = defineProps<{ stats?: CallLogStats; channelFiltered: boolean }>();
const emit = defineEmits<{
  logs: [];
  status: [value: CallStatus];
  time: [from: number, to: number];
  group: [key: "toolId" | "modelId" | "profileId", id: string];
}>();
const distributions = [
  { kind: "tools", filter: "toolId", title: "来源分布" },
  { kind: "models", filter: "modelId", title: "请求模型分布" },
  { kind: "channels", filter: "profileId", title: "实际渠道分布" },
] as const;
const volume = computed(
  () =>
    props.stats &&
    Object.values(props.stats.counts).reduce((sum, count) => sum + count, 0)
);
const tokens = computed(
  () =>
    props.stats &&
    (props.stats.usage.input !== null || props.stats.usage.output !== null)
);
const completed = computed(
  () => (props.stats?.counts.succeeded ?? 0) + (props.stats?.counts.failed ?? 0)
);
</script>
<template>
  <div class="board">
    <section class="metrics" aria-label="调用概览">
      <article>
        <span>调用次数</span><strong>{{ number(volume) }}</strong
        ><small>当前筛选范围</small>
      </article>
      <article>
        <span>{{ channelFiltered ? "相关调用成功率" : "调用成功率" }}</span
        ><strong>{{ ratio(stats?.counts.succeeded ?? 0, completed) }}</strong
        ><small>{{
          completed ? `${number(completed)} 次成功或失败` : "暂无已结算结果"
        }}</small>
      </article>
      <article>
        <span>已报告 Token</span>
        <div class="token-metric">
          <strong>{{ number(stats?.usage.input) }}</strong
          ><span>/</span><strong>{{ number(stats?.usage.output) }}</strong>
        </div>
        <small>{{ tokens ? "输入 / 输出" : "未报告输入或输出" }}</small>
      </article>
      <article>
        <span>Token 报告覆盖</span
        ><strong>{{
          ratio(stats?.reportedAttempts ?? 0, stats?.completedHttpAttempts ?? 0)
        }}</strong
        ><small v-if="stats?.completedHttpAttempts"
          >{{ stats.reportedAttempts }} /
          {{ stats.completedHttpAttempts }} 次已发送且结束的尝试</small
        ><small v-else>暂无已发送且结束的尝试</small>
      </article>
    </section>
    <section class="panel outcomes" aria-label="调用结果">
      <div class="panel-head">
        <h2>调用结果</h2>
        <button class="link" @click="emit('logs')">
          查看日志 <ArrowUpRight :size="13" />
        </button>
      </div>
      <div v-if="volume" class="outcome-bar" aria-hidden="true">
        <span
          v-for="status in callStatuses"
          :key="status"
          :class="status"
          :style="{ flexGrow: stats?.counts[status] ?? 0 }"
        />
      </div>
      <div class="outcome-items">
        <button
          v-for="status in callStatuses"
          :key="status"
          @click="emit('status', status)"
        >
          <i :class="status" />{{ statusLabels[status] }}
          <b>{{ number(stats?.counts[status]) }}</b>
        </button>
      </div>
    </section>
    <section class="panel-grid" aria-label="趋势">
      <article class="panel">
        <div class="panel-head">
          <h2>调用趋势</h2>
          <small>点击时间段查看日志</small>
        </div>
        <CallLogTrend
          v-if="stats && volume"
          :trend="stats.trend"
          kind="calls"
          @select="(from, to) => emit('time', from, to)"
        />
        <div v-else class="chart-empty">
          <ChartNoAxesCombined :size="20" />暂无调用数据
        </div>
      </article>
      <article class="panel">
        <div class="panel-head">
          <h2>Token 趋势</h2>
          <small class="legend"><i /> 输入 <i /> 输出</small>
        </div>
        <CallLogTrend
          v-if="stats && tokens"
          :trend="stats.trend"
          kind="tokens"
          @select="(from, to) => emit('time', from, to)"
        />
        <div v-else class="chart-empty">
          <ChartNoAxesCombined :size="20" />暂无已报告用量
        </div>
      </article>
    </section>
    <section class="panel-grid" aria-label="调用分组">
      <article
        v-for="{ kind, filter, title } in distributions"
        :key="kind"
        class="panel"
      >
        <div class="panel-head">
          <h2>{{ title }}</h2>
          <small>{{ kind === "channels" ? "按尝试次数" : "按调用次数" }}</small>
        </div>
        <div v-if="stats?.[kind].length" class="groups">
          <button
            v-for="group in stats[kind]"
            :key="group.id"
            @click="emit('group', filter, group.id)"
          >
            <span
              :title="
                kind === 'tools'
                  ? toolLabel(group.id)
                  : (group.label ?? group.id)
              "
              >{{
                kind === "tools"
                  ? toolLabel(group.id)
                  : (group.label ?? group.id)
              }}</span
            ><b>{{ number(group.count) }}</b
            ><i :style="{ width: ratio(group.count, stats[kind][0].count) }" />
          </button>
        </div>
        <p v-else class="quiet">
          {{ kind === "channels" ? "暂无渠道尝试" : "暂无分组数据" }}
        </p>
      </article>
    </section>
    <section class="panel cache" aria-label="缓存覆盖">
      <div class="panel-head">
        <h2>缓存覆盖</h2>
        <small>只统计同时报告输入与缓存读取量的尝试</small>
      </div>
      <dl>
        <div>
          <dt>缓存命中率</dt>
          <dd>{{ ratio(stats?.cache.read ?? 0, stats?.cache.input ?? 0) }}</dd>
        </div>
        <div>
          <dt>读取 / 可比输入 Token</dt>
          <dd>
            {{ number(stats?.cache.read) }} / {{ number(stats?.cache.input) }}
          </dd>
        </div>
        <div>
          <dt>报告覆盖</dt>
          <dd>
            {{
              ratio(stats?.cache.comparable ?? 0, stats?.cache.knownInput ?? 0)
            }}
          </dd>
          <small v-if="stats?.cache.knownInput"
            >{{ stats.cache.comparable }} /
            {{ stats.cache.knownInput }} 次已知输入量的尝试</small
          >
        </div>
      </dl>
    </section>
    <section class="panel" aria-label="渠道尝试质量">
      <div class="panel-head">
        <h2>渠道尝试质量</h2>
        <small>按实际尝试汇总</small>
      </div>
      <div v-if="stats?.channels.length" class="quality">
        <table>
          <thead>
            <tr>
              <th scope="col">实际渠道</th>
              <th scope="col">尝试</th>
              <th scope="col">成功</th>
              <th scope="col">失败</th>
              <th scope="col">取消</th>
              <th scope="col">中断</th>
              <th scope="col">成功率</th>
              <th scope="col">平均耗时</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="channel in stats.channels" :key="channel.id">
              <th scope="row">
                <button
                  class="link"
                  @click="emit('group', 'profileId', channel.id)"
                >
                  {{ channel.label ?? channel.id }}
                </button>
              </th>
              <td>{{ number(channel.count) }}</td>
              <td>{{ number(channel.succeeded) }}</td>
              <td>{{ number(channel.failed) }}</td>
              <td>{{ number(channel.cancelled) }}</td>
              <td>{{ number(channel.interrupted) }}</td>
              <td>
                {{
                  ratio(channel.succeeded, channel.succeeded + channel.failed)
                }}
              </td>
              <td>{{ duration(channel.avgDurationMs) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="quiet">暂无渠道尝试</p>
    </section>
  </div>
</template>
<style scoped>
.board {
  display: grid;
  gap: 12px;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(155px, 1fr));
  gap: 10px;
}
.metrics article,
.panel {
  min-width: 0;
  padding: 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: rgba(var(--card-bg-rgb), var(--card-opacity));
}
.metrics article {
  display: grid;
  align-content: start;
  gap: 6px;
}
.metrics article > span,
.panel small,
.metrics small,
.quiet {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.metrics strong {
  font-size: clamp(19px, 2.2vw, 26px);
  line-height: 1.12;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.token-metric {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px;
}
.token-metric span {
  color: var(--el-text-color-secondary);
}
.panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 5px 12px;
  margin-bottom: 10px;
}
.panel-head h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
}
.panel-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
  gap: 12px;
}
.outcome-bar {
  display: flex;
  height: 5px;
  overflow: hidden;
  border-radius: 3px;
  margin: 5px 0;
}
.outcome-bar span {
  flex-basis: 0;
}
.outcome-items {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 18px;
}
.outcome-items button,
.groups button,
.link {
  border: 0;
  background: none;
  font: inherit;
  cursor: pointer;
  color: inherit;
}
.outcome-items button {
  padding: 5px 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
}
.outcome-items button:hover,
.link:hover {
  color: var(--el-color-primary);
}
.outcome-items i,
.legend i {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
.outcome-bar .succeeded,
.outcome-items .succeeded,
.legend i:last-of-type {
  background: var(--el-color-success);
}
.outcome-bar .failed,
.outcome-items .failed {
  background: var(--el-color-danger);
}
.outcome-bar .cancelled,
.outcome-items .cancelled {
  background: var(--el-color-info);
}
.outcome-bar .interrupted,
.outcome-items .interrupted {
  background: var(--el-color-warning);
}
.outcome-bar .running,
.outcome-items .running,
.legend i {
  background: var(--el-color-primary);
}
.legend {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.legend i:last-of-type {
  margin-left: 8px;
}
.link {
  display: inline-flex;
  gap: 3px;
  align-items: center;
  padding: 0;
  color: var(--el-color-primary);
  font-size: 12px;
}
.chart-empty {
  height: 164px;
  display: grid;
  align-content: center;
  justify-items: center;
  gap: 6px;
  background: rgba(var(--text-color-rgb), calc(var(--card-opacity) * 0.04));
  border-radius: 6px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.groups {
  display: grid;
  max-height: 320px;
  overflow-y: auto;
  gap: 7px;
}
.groups button {
  position: relative;
  text-align: left;
  border-radius: 4px;
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  overflow: hidden;
  padding: 6px 8px;
  font-size: 12px;
  background: rgba(var(--text-color-rgb), calc(var(--card-opacity) * 0.04));
}
.groups button:hover {
  background: rgba(var(--primary-rgb), calc(var(--card-opacity) * 0.1));
}
.groups span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.groups i {
  position: absolute;
  bottom: 0;
  left: 0;
  height: 2px;
  background: var(--el-color-primary-light-3);
}
.cache dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
  gap: 12px;
  margin: 0;
}
.cache dt {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.cache dd {
  margin: 5px 0 0;
  font-size: 18px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.quality {
  overflow-x: auto;
}
.quality table {
  width: 100%;
  min-width: 490px;
  border-collapse: collapse;
  text-align: right;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.quality th,
.quality td {
  padding: 7px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.quality tr > :first-child {
  text-align: left;
  width: 32%;
}
.quality thead {
  color: var(--el-text-color-secondary);
}
.quiet {
  margin: 12px 0 1px;
}
</style>
