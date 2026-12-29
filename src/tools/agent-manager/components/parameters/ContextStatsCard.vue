<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts">
import {
  Collection,
  ChatDotRound,
  MagicStick,
  Scissor,
  Reading,
} from "@element-plus/icons-vue";
import type { ContextPreviewData } from "@/shared/chat/context";
import { formatTokenCount } from "@/utils/formatTokenCount";
import { computed } from "vue";
import type { ContextCompressionConfig } from "@/shared/chat/llm";
import { activeCompressionThreshold } from "@/shared/chat/context-compression-threshold";

import {
  describeContext,
  inputShares,
  formatShare,
  type ToolbarUsage,
} from "@/shared/chat/context-usage-display";

interface Props {
  requestUsage?: ToolbarUsage;
  simple?: boolean;
  stats: ContextPreviewData["statistics"] | null;
  error?: string | null;
  loading?: boolean;
  maxContextTokens: number;
  enabled: boolean;
  hasActivePostProcessingRules: boolean;
  compression?: ContextCompressionConfig;
}

const props = defineProps<Props>();
defineEmits<{ retry: [] }>();
const summary = computed(() =>
  describeContext(props.requestUsage, props.stats)
);
const shares = computed(() =>
  inputShares(props.requestUsage?.breakdown, props.simple)
);
const usageInput = computed(() =>
  props.enabled && props.maxContextTokens > 0 ? summary.value.input : undefined
);
const occupancy = computed(() =>
  usageInput.value === undefined
    ? 0
    : (usageInput.value / props.maxContextTokens) * 100
);
const compressionThreshold = computed(() =>
  activeCompressionThreshold(props.compression, props.maxContextTokens)
);
const compressionPercent = computed(() =>
  Math.min(
    100,
    ((compressionThreshold.value ?? 0) / props.maxContextTokens) * 100
  )
);
</script>

<template>
  <div v-if="requestUsage || stats" class="context-stats-card">
    <div class="summary-card">
      <div
        class="total-section"
        :class="{ warning: occupancy > 80, exceeded: occupancy > 100 }"
      >
        <div class="usage-pair">
          <strong>{{ summary.label }} · 输入 Token</strong>
          <span v-if="requestUsage"
            >输出
            <b>{{
              formatTokenCount(
                requestUsage.output,
                !requestUsage.outputReported
              )
            }}</b>
          </span>
          <span v-else-if="!summary.estimated && stats?.tokenizerName">{{
            stats.tokenizerName
          }}</span>
        </div>
        <div class="usage-pair">
          <div class="total-value">
            <strong>{{
              summary.input === undefined
                ? "—"
                : formatTokenCount(summary.input, summary.estimated)
            }}</strong>
            <span v-if="usageInput !== undefined"
              >/ {{ formatTokenCount(maxContextTokens) }}</span
            >
          </div>
          <strong v-if="usageInput !== undefined" class="occupancy">
            {{ summary.estimated ? "~" : "" }}{{ formatShare(occupancy) }}
          </strong>
        </div>
        <template v-if="usageInput !== undefined">
          <div class="usage-track">
            <el-progress
              aria-label="输入占用"
              :percentage="Math.min(100, occupancy)"
              color="var(--usage-color)"
              :show-text="false"
              :stroke-width="6"
            />
            <span
              v-if="
                compressionThreshold && compressionThreshold <= maxContextTokens
              "
              class="compression-marker"
              :style="{ left: `${compressionPercent}%` }"
              :title="`自动压缩：${compressionThreshold.toLocaleString()} Token`"
              aria-hidden="true"
            />
          </div>
          <div v-if="compressionThreshold" class="usage-pair compression-hint">
            <span>自动压缩线 {{ formatTokenCount(compressionThreshold) }}</span>
            <span v-if="compressionThreshold > maxContextTokens"
              >高于输入上限</span
            >
            <span v-else-if="usageInput >= compressionThreshold">已达到</span>
            <span v-else
              >还差
              {{ formatTokenCount(compressionThreshold - usageInput) }}</span
            >
          </div>
        </template>
      </div>

      <div v-if="requestUsage && shares.total" class="input-shares">
        <div class="usage-pair">
          <strong>输入构成</strong>
          <span>本地估算 {{ formatTokenCount(shares.total, true) }}</span>
        </div>
        <div class="share-list">
          <div v-for="row in shares.rows" :key="row.key" class="share-row">
            <span>{{ row.label }}</span>
            <div class="progress-bg" aria-hidden="true">
              <div
                class="progress-bar"
                :style="{ width: row.percent + '%' }"
              ></div>
            </div>
            <span>{{ formatTokenCount(row.count) }}</span>
            <span class="share-percent">{{ formatShare(row.percent) }}</span>
          </div>
        </div>
      </div>
      <!-- 分布详情 -->
      <div v-else-if="!requestUsage && stats" class="breakdown-section">
        <!-- 预设消息 -->
        <div class="breakdown-item">
          <div class="item-icon preset-icon">
            <el-icon><Collection /></el-icon>
          </div>
          <div class="item-content">
            <div class="item-header">
              <span class="item-label">预设消息</span>
              <span class="item-value">
                {{
                  stats.presetMessagesTokenCount === undefined
                    ? stats.presetMessagesCharCount.toLocaleString() + " 字符"
                    : formatTokenCount(
                        stats.presetMessagesTokenCount,
                        stats.isEstimated
                      )
                }}
              </span>
            </div>
            <div
              class="progress-bg"
              v-if="
                stats.totalTokenCount &&
                stats.presetMessagesTokenCount !== undefined
              "
            >
              <div
                class="progress-bar preset-bar"
                :style="{
                  width: `${((stats.presetMessagesTokenCount / stats.totalTokenCount) * 100).toFixed(1)}%`,
                }"
              ></div>
            </div>
          </div>
        </div>

        <!-- 世界书 -->
        <div
          class="breakdown-item"
          v-if="stats.worldbookTokenCount || stats.worldbookCharCount"
        >
          <div class="item-icon worldbook-icon">
            <el-icon><Reading /></el-icon>
          </div>
          <div class="item-content">
            <div class="item-header">
              <span class="item-label">世界书</span>
              <span class="item-value">
                {{
                  stats.worldbookTokenCount === undefined
                    ? (stats.worldbookCharCount?.toLocaleString() ?? "0") +
                      " 字符"
                    : formatTokenCount(
                        stats.worldbookTokenCount,
                        stats.isEstimated
                      )
                }}
              </span>
            </div>
            <div
              class="progress-bg"
              v-if="
                stats.totalTokenCount && stats.worldbookTokenCount !== undefined
              "
            >
              <div
                class="progress-bar worldbook-bar"
                :style="{
                  width: `${((stats.worldbookTokenCount / stats.totalTokenCount) * 100).toFixed(1)}%`,
                }"
              ></div>
            </div>
          </div>
        </div>

        <!-- 会话历史 -->
        <div class="breakdown-item">
          <div class="item-icon history-icon">
            <el-icon><ChatDotRound /></el-icon>
          </div>
          <div class="item-content">
            <div class="item-header">
              <span class="item-label">会话历史</span>
              <span class="item-value">
                {{
                  stats.chatHistoryTokenCount === undefined
                    ? stats.chatHistoryCharCount.toLocaleString() + " 字符"
                    : formatTokenCount(
                        stats.chatHistoryTokenCount,
                        stats.isEstimated
                      )
                }}
              </span>
            </div>
            <div
              class="progress-bg"
              v-if="
                stats.totalTokenCount &&
                stats.chatHistoryTokenCount !== undefined
              "
            >
              <div
                class="progress-bar history-bar"
                :style="{
                  width: `${((stats.chatHistoryTokenCount / stats.totalTokenCount) * 100).toFixed(1)}%`,
                }"
              ></div>
            </div>
          </div>
        </div>

        <!-- Token 截断 -->
        <div
          class="breakdown-item"
          v-if="stats.savedTokenCount && stats.savedTokenCount > 0"
        >
          <div class="item-icon saved-icon">
            <el-icon><Scissor /></el-icon>
          </div>
          <div class="item-content">
            <div class="item-header">
              <span class="item-label">Token 截断</span>
              <span class="item-value saved-value">
                {{
                  formatTokenCount(-stats.savedTokenCount, stats.isEstimated)
                }}
              </span>
            </div>
            <div class="item-sub-info" v-if="stats.savedCharCount">
              字符截断: -{{ stats.savedCharCount.toLocaleString() }}
            </div>
            <div class="progress-bg" v-if="stats.totalTokenCount">
              <div
                class="progress-bar saved-bar"
                :style="{
                  width: `${Math.min(100, (stats.savedTokenCount / stats.totalTokenCount) * 100).toFixed(1)}%`,
                }"
              ></div>
            </div>
          </div>
        </div>
      </div>

      <!-- 后处理 Token 变化 -->
      <div
        class="breakdown-item"
        v-if="
          !requestUsage &&
          stats &&
          hasActivePostProcessingRules &&
          stats.postProcessingTokenCount !== undefined
        "
      >
        <div class="item-icon post-process-icon">
          <el-icon><MagicStick /></el-icon>
        </div>
        <div class="item-content">
          <div class="item-header">
            <span class="item-label">{{
              stats.postProcessingTokenCount < 0 ? "后处理节省" : "后处理消耗"
            }}</span>
            <span class="item-value">
              {{
                formatTokenCount(
                  Math.abs(stats.postProcessingTokenCount),
                  stats.isEstimated
                )
              }}
            </span>
          </div>
          <div
            v-if="stats.totalTokenCount && stats.postProcessingTokenCount > 0"
            class="progress-bg"
          >
            <div
              class="progress-bar post-process-bar"
              :style="{
                width: `${((stats.postProcessingTokenCount / stats.totalTokenCount) * 100).toFixed(1)}%`,
              }"
            ></div>
          </div>
        </div>
      </div>

      <!-- 底部辅助信息 -->
      <div v-if="!requestUsage && stats" class="stats-footer">
        <div class="footer-item">
          <span class="label">总字符数:</span>
          <span class="value">
            {{ stats.totalCharCount.toLocaleString() }}
            <template v-if="stats.savedCharCount && stats.savedCharCount > 0">
              <span class="original-value"
                >/
                {{
                  (stats.totalCharCount + stats.savedCharCount).toLocaleString()
                }}</span
              >
            </template>
          </span>
        </div>
        <div class="footer-item" v-if="stats.totalTokenCount">
          <span class="label">Token/字符:</span>
          <span class="value"
            >{{ stats.isEstimated ? "~" : ""
            }}{{
              (stats.totalTokenCount / (stats.totalCharCount || 1)).toFixed(3)
            }}</span
          >
        </div>
        <div class="footer-item" v-if="stats.truncatedMessageCount">
          <span class="label">已截断消息:</span>
          <span class="value">{{ stats.truncatedMessageCount }} 条</span>
        </div>
      </div>
    </div>
  </div>
  <div
    v-if="!requestUsage && (error || (loading && !stats))"
    class="stats-feedback"
    :class="{ failed: error }"
    role="status"
  >
    <template v-if="error">
      <strong>{{
        stats ? "统计更新失败 · 保留上次结果" : "上下文统计失败"
      }}</strong>
      <span>{{ error }}</span>
      <el-button size="small" :disabled="loading" @click="$emit('retry')"
        >重新统计</el-button
      >
    </template>
    <span v-else>正在统计上下文…</span>
  </div>
</template>

<style scoped>
.context-stats-card {
  container-type: inline-size;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text-color);
  --track-color: color-mix(in srgb, var(--text-color) 13%, transparent);
}

.total-section {
  --usage-color: var(--primary-color);
  display: grid;
  gap: 6px;
}

.total-section.warning {
  --usage-color: var(--el-color-warning);
}

.total-section.exceeded {
  --usage-color: var(--el-color-danger);
}

.usage-pair {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 2px 8px;
  color: var(--text-color-secondary);
}

.usage-pair strong,
.usage-pair b {
  color: var(--text-color);
  font-weight: 600;
}

.total-value strong {
  font-size: 21px;
  line-height: 1.2;
  margin-right: 5px;
}

.usage-pair .occupancy {
  color: color-mix(in srgb, var(--usage-color) 78%, var(--text-color));
  font-size: 17px;
}

.usage-track {
  position: relative;
  margin-block: 3px;
}

.usage-track :deep(.el-progress-bar__outer),
.share-row .progress-bg {
  background: var(--track-color);
}

.compression-marker {
  position: absolute;
  top: -3px;
  bottom: -3px;
  width: 2px;
  transform: translateX(-1px);
  background: var(--text-color);
  border-radius: 1px;
}

.compression-hint {
  font-size: 11px;
}

.input-shares {
  border-top: 1px solid var(--track-color);
  padding-top: 10px;
}

.share-list {
  display: grid;
  grid-template-columns: max-content 1fr max-content max-content;
  gap: 6px 10px;
  margin-top: 8px;
}

.share-row {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  align-items: center;
  text-align: right;
  line-height: 1.5;
}

.share-row > :first-child {
  text-align: left;
}

.share-row .progress-bar {
  min-width: 1px;
  background: var(--primary-color);
}

.share-percent {
  color: var(--text-color-secondary);
}

@container (max-width: 235px) {
  .share-list {
    grid-template-columns: 1fr max-content max-content;
    column-gap: 6px;
  }

  .share-row .progress-bg {
    display: none;
  }
}

.stats-feedback {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin-top: 8px;
  color: var(--text-color-secondary);
  overflow-wrap: anywhere;
}
.stats-feedback.failed {
  color: var(--warning-color);
}

.summary-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 分布详情 */
.breakdown-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.breakdown-item {
  display: flex;
  align-items: center;
  gap: 10px;
}

.item-icon {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  flex-shrink: 0;
}

.preset-icon {
  background-color: rgba(139, 92, 246, 0.1);
  color: #8b5cf6;
}
.history-icon {
  background-color: rgba(16, 185, 129, 0.1);
  color: #10b981;
}

.item-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0; /* 防止溢出 */
}

.item-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
}

.item-label {
  color: var(--text-color-secondary);
}

.item-sub-info {
  font-size: 10px;
  color: var(--text-color-secondary);
  opacity: 0.8;
  margin-top: -2px;
}

.item-value {
  font-weight: 600;
  color: var(--text-color);
  font-family: "Consolas", monospace;
}

.progress-bg {
  height: 4px;
  background-color: var(--border-color-light);
  border-radius: 2px;
  overflow: hidden;
}

.progress-bar {
  height: 100%;
  border-radius: 2px;
  transition: width 0.3s ease;
}

.preset-bar {
  background-color: #8b5cf6;
}
.worldbook-icon {
  background-color: rgba(245, 158, 11, 0.1);
  color: #f59e0b;
}
.worldbook-bar {
  background-color: #f59e0b;
}
.history-bar {
  background-color: #10b981;
}
.post-process-icon {
  background-color: rgba(236, 72, 153, 0.1);
  color: #ec4899;
}
.post-process-bar {
  background-color: #ec4899;
}

.saved-icon {
  background-color: rgba(16, 185, 129, 0.1);
  color: #10b981;
}
.saved-bar {
  background-color: #10b981;
}
.saved-value {
  color: var(--el-color-success);
}

/* 底部辅助信息 */
.stats-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}

.footer-item {
  font-size: 11px;
  color: var(--text-color-secondary);
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  background-color: var(--bg-color-soft);
  border: 1px solid var(--border-color-light);
  border-radius: 6px;
  transition: all 0.2s ease;
}

.footer-item:hover {
  background-color: var(--border-color-light);
  color: var(--text-color);
}

.footer-item .value {
  font-family: "Consolas", monospace;
  color: var(--text-color);
  font-weight: 500;
}

.original-value {
  font-size: 0.9em;
  opacity: 0.5;
  font-weight: normal;
  margin-left: 2px;
  text-decoration: line-through;
}
</style>
