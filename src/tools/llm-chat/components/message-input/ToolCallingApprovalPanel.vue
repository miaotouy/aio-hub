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
import { computed, ref, watch } from "vue";
import CanvasCandidateDiff from "@/tools/web-canvas/components/CanvasCandidateDiff.vue";
import ApprovalRequestDetails from "./ApprovalRequestDetails.vue";
import type { ApprovalPanelRequest } from "./chatPanelTypes";
import type { ArbitrationPresentation } from "@/services/decision-arbiter/presentation";
import {
  Play,
  X,
  ShieldCheck,
  Terminal,
  ChevronRight,
  ChevronDown,
  AlertCircle,
  Volume2,
  VolumeX,
} from "lucide-vue-next";

const props = withDefaults(
  defineProps<{
    requests: ApprovalPanelRequest[];
    windowRequestCount?: number;
    showSilentControl?: boolean;
    silentBusy?: boolean;
    isSilent?: boolean;
    waiting?: boolean;
    loadFailed?: boolean;
    busy?: Set<string>;
    presentations?: Record<string, ArbitrationPresentation | null>;
    sessionKey?: string | null;
    now?: number;
  }>(),
  { windowRequestCount: 0, busy: () => new Set(), presentations: () => ({}) }
);
const emit = defineEmits<{
  approve: [id: string];
  reject: [id: string];
  approveAll: [];
  rejectAll: [];
  refresh: [];
  "update:isSilent": [value: boolean];
}>();
const hasRequests = computed(() => props.requests.length > 0);
const hasExternalRequests = computed(() =>
  props.requests.some((r) => !!r.externalId)
);
const hasLocalRequests = computed(() =>
  props.requests.some((r) => !r.externalId)
);
const countdownNow = ref(Date.now());
watch(
  () =>
    props.now === undefined &&
    props.requests.some((item) => item.expiresAt != null),
  (hasDeadline, _, onCleanup) => {
    if (!hasDeadline) return;
    countdownNow.value = Date.now();
    const timer = setInterval(() => {
      countdownNow.value = Date.now();
    }, 1000);
    onCleanup(() => clearInterval(timer));
  },
  { immediate: true }
);
function formatApprovalWait(expiresAt: number): string {
  const seconds = Math.max(
    0,
    Math.ceil((expiresAt - (props.now ?? countdownNow.value)) / 1000)
  );
  return seconds > 0
    ? "剩余 " + seconds + " 秒 · 超时将自动拒绝"
    : "正在超时拒绝";
}
const expandedDiffs = ref(new Set<string>());
const expandedArbiterIds = ref(new Set<string>());
function toggleDiff(id: string) {
  if (expandedDiffs.value.has(id)) expandedDiffs.value.delete(id);
  else expandedDiffs.value.add(id);
}
function toggleArbiterDetail(id: string) {
  if (expandedArbiterIds.value.has(id)) expandedArbiterIds.value.delete(id);
  else expandedArbiterIds.value.add(id);
}
watch(
  () => props.sessionKey,
  () => expandedDiffs.value.clear()
);
function getPresentation(requestId: string) {
  const presentation = props.presentations[requestId];
  return presentation?.kind === "jev" || presentation?.kind === "llm"
    ? presentation
    : null;
}
function unmetScores(requestId: string) {
  return getPresentation(requestId)
    ?.metrics?.filter((metric) => metric.requirement?.met === false)
    .map((metric) => metric.label)
    .join("、");
}
</script>

<template>
  <transition name="slide-up">
    <div
      v-if="hasRequests || (waiting && loadFailed)"
      class="tool-approval-bar chat-approval"
      :data-state="loadFailed ? 'load-failed' : 'pending'"
      :data-busy="busy.size > 0 || silentBusy ? 'true' : undefined"
      :data-mode="isSilent ? 'silent' : 'normal'"
      data-testid="tool-approval-bar"
    >
      <div class="bar-header chat-approval-header">
        <div class="header-left">
          <ShieldCheck :size="16" class="security-icon" />
          <span class="header-title chat-approval-title">工具调用申请</span>
          <span class="request-count">{{ requests.length }} 个待处理</span>
        </div>
        <div class="header-actions chat-approval-actions">
          <el-button-group v-if="hasRequests" size="small">
            <el-button
              type="primary"
              plain
              :disabled="busy.size > 0 || silentBusy"
              @click="emit('approveAll')"
            >
              <template #icon><Play :size="14" /></template>
              全部允许
            </el-button>
            <el-button
              plain
              :disabled="busy.size > 0 || silentBusy"
              @click="emit('rejectAll')"
            >
              <template #icon><X :size="14" /></template>
              全部拒绝
            </el-button>
          </el-button-group>

          <div
            v-if="showSilentControl || windowRequestCount"
            class="divider"
          ></div>

          <el-tooltip
            v-if="showSilentControl || windowRequestCount"
            :content="
              isSilent
                ? '静默模式：执行完后停止循环'
                : '常规模式：执行完后继续循环'
            "
            placement="top"
            :show-after="500"
          >
            <el-button
              size="small"
              :type="isSilent ? 'warning' : 'info'"
              :plain="!isSilent"
              class="silent-toggle"
              :disabled="silentBusy || busy.size > 0"
              @click="emit('update:isSilent', !isSilent)"
            >
              <template #icon>
                <component :is="isSilent ? VolumeX : Volume2" :size="14" />
              </template>
              {{ isSilent ? "静默执行" : "常规循环" }}
            </el-button>
          </el-tooltip>
        </div>
      </div>

      <div v-if="loadFailed" class="load-error" role="alert">
        读取待审批请求失败
        <el-button link @click="emit('refresh')">重试</el-button>
      </div>
      <div class="request-list chat-approval-list">
        <div
          v-for="item in requests"
          :key="item.id"
          class="request-item chat-approval-item"
          data-testid="approval-request-item"
          :data-request-id="item.request.requestId"
        >
          <div class="item-info">
            <div class="item-main">
              <div
                class="tool-tag"
                :class="{
                  'is-invalid': item.request.validation?.isValid === false,
                }"
              >
                <Terminal :size="12" />
                {{ item.request.methodDisplayName || item.request.toolName }}
                <AlertCircle
                  v-if="item.request.validation?.isValid === false"
                  :size="12"
                  class="error-icon"
                />
              </div>
              <!-- JEV 仲裁结果微标签（§3.1） -->
              <div
                v-if="getPresentation(item.request.requestId)"
                class="jev-badge"
                :class="{
                  'is-degraded': getPresentation(item.request.requestId)
                    ?.degraded,
                }"
                :data-testid="
                  getPresentation(item.request.requestId)?.kind === 'llm'
                    ? 'approval-llm-badge'
                    : 'approval-jev-badge'
                "
                :data-jev-action="
                  getPresentation(item.request.requestId)?.action
                "
                :data-jev-degraded="
                  getPresentation(item.request.requestId)?.degraded
                "
              >
                <span class="jev-dot"></span>
                <template
                  v-if="getPresentation(item.request.requestId)?.degraded"
                >
                  {{
                    getPresentation(item.request.requestId)?.kind === "llm"
                      ? "LLM 审核暂不可用 · 需人工确认"
                      : "Jev 离线 · 安全兜底"
                  }}
                </template>
                <template v-else>
                  {{
                    getPresentation(item.request.requestId)?.kind === "llm"
                      ? "LLM"
                      : "Jev"
                  }}
                  审核 · 需人工确认
                  <template
                    v-if="getPresentation(item.request.requestId)?.riskLabel"
                  >
                    · {{ getPresentation(item.request.requestId)?.riskLabel }}
                  </template>
                  <template
                    v-if="
                      getPresentation(item.request.requestId)?.riskPercent !=
                      null
                    "
                  >
                    · 风险
                    {{ getPresentation(item.request.requestId)?.riskPercent }}%
                  </template>
                  <template
                    v-if="
                      getPresentation(item.request.requestId)?.intentPercent !=
                      null
                    "
                  >
                    · 意图
                    {{
                      getPresentation(item.request.requestId)?.intentPercent
                    }}%
                  </template>
                </template>
              </div>
              <div
                v-if="item.request.validation?.isValid === false"
                class="validation-error"
              >
                {{ item.request.validation.reason || "解析或验证错误" }}
              </div>
              <div class="item-actions chat-approval-item-actions">
                <el-tooltip
                  v-if="item.request.validation?.isValid === false"
                  content="该工具调用可能存在错误，是否仍要尝试执行？"
                  placement="top"
                  :show-after="300"
                >
                  <el-button
                    size="small"
                    plain
                    type="warning"
                    aria-label="允许"
                    :disabled="busy.has(item.id) || silentBusy"
                    data-testid="approval-allow"
                    @click="emit('approve', item.id)"
                  >
                    <template #icon><Play :size="12" /></template>
                    允许
                  </el-button>
                </el-tooltip>
                <el-tooltip
                  v-else
                  content="允许"
                  placement="top"
                  :show-after="500"
                >
                  <el-button
                    size="small"
                    plain
                    type="primary"
                    aria-label="允许"
                    :disabled="busy.has(item.id) || silentBusy"
                    data-testid="approval-allow"
                    @click="emit('approve', item.id)"
                  >
                    <template #icon><Play :size="12" /></template>
                    允许
                  </el-button>
                </el-tooltip>

                <el-tooltip content="拒绝" placement="top" :show-after="500">
                  <el-button
                    size="small"
                    plain
                    aria-label="拒绝"
                    :disabled="busy.has(item.id) || silentBusy"
                    data-testid="approval-reject"
                    @click="emit('reject', item.id)"
                  >
                    <template #icon><X :size="12" /></template>
                    拒绝
                  </el-button>
                </el-tooltip>
              </div>
            </div>
            <div
              v-if="getPresentation(item.request.requestId)?.reason"
              class="arbiter-reason"
            >
              {{ getPresentation(item.request.requestId)?.reason }}
            </div>
            <template
              v-if="
                item.request.args?.type === 'canvasFileEdit' &&
                typeof item.request.args.candidateId === 'string'
              "
            >
              <el-button
                link
                :aria-expanded="expandedDiffs.has(item.id)"
                @click="toggleDiff(item.id)"
                >{{
                  expandedDiffs.has(item.id) ? "收起差异" : "查看差异"
                }}</el-button
              >
              <CanvasCandidateDiff
                v-if="expandedDiffs.has(item.id)"
                :candidate-id="item.request.args.candidateId"
              />
            </template>
            <ApprovalRequestDetails
              v-else
              :details="
                item.approval
                  ? item.approval.details
                  : (item.request.nativeArgs ?? item.request.args)
              "
            />
            <!-- 可折叠仲裁证据面板（§3.1） -->
            <button
              v-if="getPresentation(item.request.requestId)"
              class="arbiter-detail-toggle chat-approval-detail-toggle"
              :aria-expanded="expandedArbiterIds.has(item.request.requestId)"
              @click.stop="toggleArbiterDetail(item.request.requestId)"
            >
              <component
                :is="
                  expandedArbiterIds.has(item.request.requestId)
                    ? ChevronDown
                    : ChevronRight
                "
                :size="11"
              />
              {{
                getPresentation(item.request.requestId)?.kind === "llm"
                  ? "LLM"
                  : "Jev"
              }}
              审核详情
              <span v-if="unmetScores(item.request.requestId)" class="is-unmet">
                未达标：{{ unmetScores(item.request.requestId) }}
              </span>
              {{ getPresentation(item.request.requestId)?.model || "" }}
              <template
                v-if="
                  getPresentation(item.request.requestId)?.durationMs != null
                "
              >
                · {{ getPresentation(item.request.requestId)?.durationMs }}ms
              </template>
            </button>
            <div
              v-if="
                expandedArbiterIds.has(item.request.requestId) &&
                getPresentation(item.request.requestId)
              "
              class="arbiter-detail-panel"
            >
              <p
                v-if="
                  !getPresentation(item.request.requestId)?.metrics?.length &&
                  !getPresentation(item.request.requestId)?.assessmentDetails
                    ?.length
                "
                class="arbiter-reason"
              >
                {{ getPresentation(item.request.requestId)?.reason }}
              </p>
              <div
                v-for="detail in getPresentation(item.request.requestId)
                  ?.assessmentDetails"
                :key="detail.label"
                class="arbiter-assessment-row"
              >
                <span>{{ detail.label }}</span>
                <span
                  >{{ detail.value
                  }}<template v-if="detail.confidencePercent != null">
                    · 置信度 {{ detail.confidencePercent }}%</template
                  ></span
                >
              </div>
              <div
                v-for="metric in getPresentation(item.request.requestId)
                  ?.metrics"
                :key="metric.key"
                class="arbiter-meter"
                :class="{
                  'is-unmet': metric.requirement?.met === false,
                  'is-met': metric.requirement?.met,
                }"
              >
                <span class="meter-label">{{ metric.label }}</span>
                <div class="meter-track" aria-hidden="true">
                  <div
                    class="meter-fill"
                    :style="{ width: `${metric.percent}%` }"
                  ></div>
                  <span
                    v-if="metric.requirement"
                    class="meter-threshold"
                    :style="{ left: `${metric.requirement.percent}%` }"
                  ></span>
                </div>
                <span class="meter-value"
                  >{{ metric.prefix }}{{ metric.percent }}%</span
                >
                <template v-if="metric.requirement">
                  <span class="meter-limit"
                    >需 {{ metric.requirement.operator }}
                    {{ metric.requirement.percent }}%</span
                  >
                  <span class="meter-status">{{
                    metric.requirement.met ? "达标" : "未达标"
                  }}</span>
                </template>
              </div>
            </div>
            <div
              v-if="item.expiresAt != null"
              class="approval-countdown"
              role="timer"
            >
              {{ formatApprovalWait(item.expiresAt) }}
            </div>
          </div>
        </div>
      </div>

      <div class="bar-footer">
        <AlertCircle :size="12" />
        <span v-if="hasExternalRequests && hasLocalRequests">
          包含当前会话和 VCP 的工具调用请求，请核对操作和目标路径后再允许。
        </span>
        <span v-else-if="hasExternalRequests">
          这些请求来自 VCP，请核对操作和目标路径后再允许。
        </span>
        <span v-else>
          这些工具将以你的身份在本地执行，请确认安全后再允许。
        </span>
      </div>
    </div>
  </transition>
</template>

<style scoped>
.tool-approval-bar {
  margin: var(--chat-approval-margin, 0 8px 12px);
  padding: var(--chat-approval-padding, 14px);
  background-color: var(
    --chat-approval-bg,
    color-mix(in srgb, var(--card-bg) 94%, var(--el-bg-color))
  );
  backdrop-filter: blur(var(--ui-blur));
  border: var(
    --chat-approval-border,
    var(--border-width) solid var(--border-color)
  );
  border-radius: var(--chat-approval-radius, 12px);
  box-shadow: var(--chat-approval-shadow, var(--el-box-shadow-light));
  display: flex;
  flex-direction: column;
  gap: var(--chat-approval-gap, 12px);
  z-index: 100;
  position: relative;
  overflow: hidden;
}

.bar-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--chat-approval-header-gap, 16px);
  flex-wrap: wrap;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.divider {
  width: 1px;
  height: 16px;
  background-color: var(--border-color);
  opacity: 0.5;
}

.silent-toggle {
  transition: all 0.3s ease;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.security-icon {
  color: var(--el-color-primary);
}

.header-title {
  font-weight: 600;
  font-size: 14px;
  color: var(--chat-approval-title-color, var(--text-color-primary));
}

.request-count {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-color-secondary);
}

.request-list {
  display: flex;
  flex-direction: column;
  gap: var(--chat-approval-item-gap, 8px);
  max-height: min(45vh, 480px);
  overflow-y: auto;
  padding-right: 4px;
}

/* 自定义滚动条 */
.request-list::-webkit-scrollbar {
  width: 4px;
}

.request-list::-webkit-scrollbar-track {
  background: transparent;
}

.request-list::-webkit-scrollbar-thumb {
  background: rgba(var(--el-text-color-secondary-rgb), 0.2);
  border-radius: 10px;
}

.request-list::-webkit-scrollbar-thumb:hover {
  background: rgba(var(--el-text-color-secondary-rgb), 0.4);
}

.request-item {
  display: block;
  flex-shrink: 0;
  padding: var(--chat-approval-item-padding, 10px 12px);
  background: var(--chat-approval-item-bg, var(--el-fill-color-blank));
  border-radius: var(--chat-approval-item-radius, 8px);
  border: var(
    --chat-approval-item-border,
    var(--border-width) solid var(--border-color)
  );
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
  position: relative;
  overflow: hidden;
}

.request-item:has(.is-invalid) {
  border-color: var(--el-color-danger);
}

.request-item:hover {
  border-color: rgba(var(--el-color-primary-rgb), 0.4);
}

.item-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.item-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.tool-tag {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-color-primary);
  min-width: 0;
  overflow-wrap: anywhere;
  flex: 1;
}

.tool-tag > svg {
  flex-shrink: 0;
  color: var(--el-color-primary);
}

.tool-tag.is-invalid {
  color: var(--el-color-danger);
  background: rgba(var(--el-color-danger-rgb), 0.1);
}

.error-icon {
  color: var(--el-color-danger);
}

.validation-error {
  font-size: 11px;
  font-weight: 500;
  color: var(--el-color-danger);
  background: rgba(var(--el-color-danger-rgb), calc(var(--card-opacity) * 0.1));
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid rgba(var(--el-color-danger-rgb), 0.2);
  display: inline-block;
  width: fit-content;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.approval-countdown {
  width: fit-content;
  font-size: 11px;
  color: var(--el-color-warning);
  font-variant-numeric: tabular-nums;
}

/* ----- JEV 仲裁建议（§3.1 视觉规范） ----- */
.jev-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 4px;
  flex-wrap: wrap;
  line-height: 1.5;
  background-color: rgba(
    var(--el-color-warning-rgb),
    calc(var(--card-opacity) * 0.15)
  );
  color: var(--el-color-warning);
}

.jev-badge.is-degraded {
  background-color: rgba(
    var(--el-color-info-rgb),
    calc(var(--card-opacity) * 0.15)
  );
  color: var(--el-color-info);
}

.jev-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: currentColor;
  flex-shrink: 0;
}

.arbiter-detail-toggle {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  align-self: flex-start;
  font-size: 11px;
  font-family: var(--font-family-mono);
  color: var(--text-color-secondary);
  background: transparent;
  border: none;
  padding: 0;
  cursor: pointer;
}

.arbiter-detail-toggle:hover {
  color: var(--el-color-primary);
}

.arbiter-detail-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  background: rgba(var(--el-fill-color-rgb), calc(var(--card-opacity) * 0.2));
}

.arbiter-meter {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-color-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.meter-label {
  width: 5em;
}

.meter-track {
  position: relative;
  flex: 1;
  height: 4px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--text-color-secondary) 16%, transparent);
}

.meter-fill {
  height: 100%;
  border-radius: inherit;
  background: currentColor;
}

.is-met .meter-fill {
  background: var(--el-color-success);
}

.meter-threshold {
  position: absolute;
  top: -3px;
  width: 2px;
  height: 10px;
  transform: translateX(-50%);
  background: var(--text-color-primary);
}

.meter-value {
  min-width: 6ch;
  text-align: right;
}

.meter-limit {
  min-width: 6em;
  text-align: right;
}

.meter-status {
  width: 3em;
  text-align: right;
}

.is-unmet {
  color: color-mix(
    in srgb,
    var(--el-color-warning) 78%,
    var(--text-color-primary)
  );
  font-weight: 600;
}

.arbiter-reason {
  font-size: 11px;
  color: var(--text-color-secondary);
  line-height: 1.5;
}

.arbiter-assessment-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  color: var(--text-color-secondary);
}

.item-actions {
  display: flex;
  gap: 6px;
  margin-left: auto;
  flex-shrink: 0;
}

.item-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.item-actions :deep(.el-button) {
  padding: var(--chat-approval-button-padding, 5px 8px);
}

.bar-footer {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 0 2px;
  font-size: 11px;
  color: var(--text-color-secondary);
  line-height: 1.5;
}

.bar-footer > svg {
  flex-shrink: 0;
  margin-top: 2px;
}

.load-error {
  color: var(--el-color-danger);
  font-size: 12px;
}

@media (prefers-reduced-motion: reduce) {
  .slide-up-enter-active,
  .slide-up-leave-active {
    transition: none;
  }
}

/* 动画 */
.slide-up-enter-active,
.slide-up-leave-active {
  transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}

.slide-up-enter-from,
.slide-up-leave-to {
  transform: translateY(20px);
  opacity: 0;
}
</style>
