<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ArrowDownToLine, ArrowUpRight, ListTree } from "lucide-vue-next";
import type { CallLogDetail, CallUsage } from "@/shared/runtime/call-logs";
import {
  cacheUsage,
  duration,
  failureLabel,
  number,
  operationLabels,
  purposeLabel,
  reasonLabel,
  stamp,
  statusLabels,
  toolLabel,
} from "./labels";
defineProps<{
  detail?: CallLogDetail;
  loading?: boolean;
  error?: string;
  exporting?: boolean;
}>();
const emit = defineEmits<{ source: []; retry: []; export: [callId: string] }>();
const usageStatus = (usage?: CallUsage) =>
  usage?.status === "reported"
    ? "完整报告"
    : usage?.status === "partial"
      ? "部分已知"
      : "未报告";
const tokenLine = (usage?: CallUsage) =>
  !usage || (usage.input == null && usage.output == null)
    ? "未报告"
    : `${number(usage.input)} 输入 / ${number(usage.output)} 输出`;
</script>
<template>
  <div class="detail-content" :aria-busy="loading">
    <div v-if="error" class="feedback" role="alert">
      {{ error }}
      <el-button size="small" @click="emit('retry')">重试</el-button>
    </div>
    <div v-if="!detail" class="placeholder">
      <ListTree :size="24" /><span>{{
        loading ? "正在读取调用…" : "选择一条调用查看详情"
      }}</span>
    </div>
    <template v-else>
      <section>
        <h3>概览</h3>
        <div class="headline">
          <strong>{{ statusLabels[detail.call.status] }}</strong
          ><span>{{ operationLabels[detail.call.operation] }}</span>
        </div>
        <p
          v-if="
            detail.call.errorMessage ||
            failureLabel(detail.call.errorCode, detail.call.outputObserved)
          "
          class="error-message"
        >
          {{
            detail.call.errorMessage ||
            failureLabel(detail.call.errorCode, detail.call.outputObserved)
          }}<template v-if="detail.call.outputObserved">
            · 已收到部分输出</template
          >
        </p>
        <dl>
          <dt>开始时间</dt>
          <dd>{{ stamp(detail.call.startedAt) }}</dd>
          <dt>来源</dt>
          <dd>
            {{ toolLabel(detail.call.context.toolId) }} ·
            {{
              purposeLabel(detail.call.context.purpose, detail.call.operation)
            }}
          </dd>
          <template v-if="detail.call.context.agentName"
            ><dt>智能体</dt>
            <dd>{{ detail.call.context.agentName }}</dd></template
          >
          <dt>请求目标</dt>
          <dd>
            {{
              detail.call.requested.profileName ??
              detail.call.requested.profileId
            }}<template v-if="detail.call.requested.modelId">
              /
              {{
                detail.call.requested.modelName ?? detail.call.requested.modelId
              }}</template
            >
          </dd>
          <template v-if="detail.call.lastTarget"
            ><dt>
              {{ detail.call.status === "succeeded" ? "成功目标" : "最后尝试" }}
            </dt>
            <dd>
              {{
                detail.call.lastTarget.profileName ??
                detail.call.lastTarget.profileId
              }}<template v-if="detail.call.lastTarget.modelId">
                /
                {{
                  detail.call.lastTarget.modelName ??
                  detail.call.lastTarget.modelId
                }}</template
              >
            </dd></template
          >
          <dt>总耗时</dt>
          <dd>{{ duration(detail.call.durationMs) }}</dd>
          <template v-if="detail.call.firstOutputMs != null"
            ><dt>首输出</dt>
            <dd>{{ duration(detail.call.firstOutputMs) }}</dd></template
          >
          <template v-if="detail.call.finishReason"
            ><dt>停止原因</dt>
            <dd>{{ detail.call.finishReason }}</dd></template
          >
        </dl>
        <el-button
          size="small"
          :disabled="loading || exporting"
          @click="emit('export', detail.call.callId)"
          ><ArrowDownToLine :size="14" />导出本条 JSON</el-button
        >
        <el-button
          v-if="
            detail.call.context.toolId === 'llm-chat' &&
            detail.call.context.sessionId
          "
          size="small"
          @click="emit('source')"
          >回到来源 <ArrowUpRight :size="14"
        /></el-button>
      </section>
      <section>
        <h3>
          渠道尝试 <small>{{ detail.call.attemptCount }}</small>
        </h3>
        <p v-if="!detail.attempts.length" class="muted">
          {{
            detail.call.status === "running"
              ? "等待渠道执行摘要"
              : "暂无渠道尝试"
          }}
        </p>
        <ol>
          <li v-for="attempt in detail.attempts" :key="attempt.attemptIndex">
            <div class="headline">
              <strong>{{
                attempt.target.profileName ?? attempt.target.profileId
              }}</strong
              ><span>{{ statusLabels[attempt.status] }}</span>
            </div>
            <p v-if="attempt.target.modelId">
              {{ attempt.target.modelName ?? attempt.target.modelId }}
            </p>
            <div class="muted">
              {{ duration(attempt.durationMs) }} ·
              {{ attempt.httpRequestCount }} 次 HTTP<template
                v-if="attempt.httpStatus"
              >
                · HTTP {{ attempt.httpStatus }}</template
              ><template v-if="attempt.ttfbMs != null">
                · 首字节 {{ duration(attempt.ttfbMs) }}</template
              ><template v-if="attempt.firstOutputMs != null">
                · 首输出 {{ duration(attempt.firstOutputMs) }}</template
              >
            </div>
            <p
              v-if="
                attempt.errorMessage ||
                failureLabel(attempt.errorCode, attempt.ttfbMs != null)
              "
              class="error-message"
            >
              {{
                attempt.errorMessage ||
                failureLabel(attempt.errorCode, attempt.ttfbMs != null)
              }}
            </p>
            <p v-if="attempt.retryAction">
              {{ attempt.retryAction === "retry" ? "切换候选渠道" : "停止尝试"
              }}<template v-if="reasonLabel(attempt.retryReason)">
                · {{ reasonLabel(attempt.retryReason) }}</template
              >
            </p>
            <p class="muted">
              {{ tokenLine(attempt.usage)
              }}<template
                v-if="
                  attempt.usage?.input != null || attempt.usage?.output != null
                "
              >
                · {{ usageStatus(attempt.usage) }}</template
              >
            </p>
            <p v-if="cacheUsage(attempt.usage)" class="muted">
              {{ cacheUsage(attempt.usage) }}
            </p>
            <p v-if="attempt.media" class="muted">
              <template v-if="attempt.media.images"
                >图片 {{ attempt.media.images }} </template
              ><template v-if="attempt.media.videos"
                >视频 {{ attempt.media.videos }} </template
              ><template v-if="attempt.media.audios"
                >音频 {{ attempt.media.audios }} </template
              ><template v-if="attempt.media.audioSeconds != null"
                >· {{ number(attempt.media.audioSeconds) }} 秒</template
              >
            </p>
          </li>
        </ol>
      </section>
      <section>
        <h3>用量</h3>
        <dl>
          <dt>所有尝试</dt>
          <dd>
            {{ tokenLine(detail.call.usage)
            }}<template
              v-if="
                detail.call.usage?.input != null ||
                detail.call.usage?.output != null
              "
            >
              · {{ usageStatus(detail.call.usage) }}</template
            >
          </dd>
          <template v-if="detail.call.resultUsage"
            ><dt>成功尝试</dt>
            <dd>{{ tokenLine(detail.call.resultUsage) }}</dd></template
          >
          <dt>缓存读取</dt>
          <dd>{{ number(detail.call.usage?.cacheRead) }}</dd>
          <dt>缓存写入</dt>
          <dd>{{ number(detail.call.usage?.cacheWrite) }}</dd>
          <dt>推理 Token</dt>
          <dd>{{ number(detail.call.usage?.reasoning) }}</dd>
          <template v-if="detail.call.resultUsage?.estimated"
            ><dt>本地估算</dt>
            <dd>
              {{
                tokenLine({
                  ...detail.call.resultUsage,
                  ...detail.call.resultUsage.estimated,
                })
              }}
            </dd></template
          >
        </dl>
      </section>
      <details>
        <summary>技术详情</summary>
        <dl>
          <dt>调用 ID</dt>
          <dd>{{ detail.call.callId }}</dd>
          <template
            v-for="[label, value] in [
              ['请求 ID', detail.call.requestId],
              ['任务 ID', detail.call.context.taskId],
              ['会话 ID', detail.call.context.sessionId],
              ['节点 ID', detail.call.context.nodeId],
            ]"
            :key="label"
            ><template v-if="value"
              ><dt>{{ label }}</dt>
              <dd>{{ value }}</dd></template
            ></template
          >
        </dl>
        <div
          v-for="attempt in detail.attempts"
          :key="attempt.attemptIndex"
          class="technical-attempt"
        >
          <b>尝试 {{ attempt.attemptIndex }}</b>
          <dl>
            <template
              v-for="[label, value] in [
                ['请求 ID', attempt.requestId],
                ['上游请求 ID', attempt.upstreamRequestId],
                ['上游任务 ID', attempt.upstreamTaskId],
                ['上游模型', attempt.reportedModel],
                ['适配器', attempt.target.adapterId],
                ['服务方', attempt.target.providerType],
                ['端点', attempt.endpointOrigin],
                [
                  '响应方式',
                  attempt.httpRequestCount
                    ? attempt.streaming
                      ? '流式'
                      : '非流式'
                    : undefined,
                ],
                ['错误码', attempt.errorCode],
                ['响应流读取错误码', attempt.streamReadFailure?.code],
                [
                  '中断前已读响应体',
                  attempt.streamReadFailure &&
                    `${number(attempt.streamReadFailure.receivedBytes)} 字节`,
                ],
                [
                  '末次收包至读取失败',
                  attempt.streamReadFailure?.silentMs != null &&
                    duration(attempt.streamReadFailure.silentMs),
                ],
              ]"
              :key="label"
              ><template v-if="value"
                ><dt>{{ label }}</dt>
                <dd>{{ value }}</dd></template
              ></template
            >
          </dl>
          <dl v-if="attempt.usage?.reportedFields">
            <template
              v-for="(value, key) in attempt.usage.reportedFields"
              :key="key"
              ><dt>{{ key }}</dt>
              <dd>{{ number(value) }}</dd></template
            >
          </dl>
        </div>
      </details>
    </template>
  </div>
</template>
<style scoped>
.detail-content {
  padding: 0 14px 14px;
  color: var(--el-text-color-primary);
  overflow-wrap: anywhere;
  font-size: 12px;
}
section {
  padding: 13px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
section h3 {
  margin: 0 0 9px;
  font-size: 13px;
}
h3 small {
  color: var(--el-text-color-secondary);
  font-weight: 400;
}
.headline {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.headline span,
.muted,
dt {
  color: var(--el-text-color-secondary);
}
dl {
  display: grid;
  grid-template-columns: minmax(64px, max-content) minmax(0, 1fr);
  gap: 6px 11px;
  margin: 9px 0;
}
dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
ol {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 7px;
}
li {
  padding: 9px;
  border: 1px solid var(--el-border-color-lighter);
  background: rgba(var(--text-color-rgb), calc(var(--card-opacity) * 0.04));
  border-radius: 5px;
}
p {
  margin: 5px 0;
}
.placeholder {
  display: grid;
  justify-items: center;
  gap: 8px;
  color: var(--el-text-color-secondary);
  padding: 34px 8px;
}
.feedback {
  margin-top: 10px;
  color: var(--el-color-danger);
}
.error-message {
  white-space: pre-wrap;
  color: var(--el-color-danger);
  line-height: 1.6;
  user-select: text;
}
details {
  margin-top: 12px;
}
summary {
  cursor: pointer;
}
.technical-attempt {
  margin-top: 10px;
}
</style>
