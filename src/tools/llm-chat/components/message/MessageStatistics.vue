<script setup lang="ts">
import { computed, type Component } from "vue";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  CaseSensitive,
  Coins,
  Database,
  DatabaseZap,
  Gauge,
  Timer,
  Zap,
} from "lucide-vue-next";
import { getMessagePerformanceMetadata } from "@/shared/chat/message-performance";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import { useChatSettings } from "../../composables/settings/useChatSettings";

const props = defineProps<{
  message: ChatMessageNode;
  usageMessage?: ChatMessageNode;
  charCount?: number;
  screenshotMode?: boolean;
}>();
const { settings } = useChatSettings();

interface Statistic {
  id: string;
  type: "char" | "token" | "performance";
  icon: Component;
  value: string;
  description: string;
}

const compactNumber = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const exactNumber = (value: number) => value.toLocaleString("en-US");
const formatCount = (value: number) =>
  value >= 10_000
    ? compactNumber.format(value).toLowerCase()
    : exactNumber(value);

const statistics = computed(() => {
  const stats: Statistic[] = [];
  const metadata = props.message.metadata;
  const usageSource = props.usageMessage ?? props.message;
  const usageMetadata = usageSource.metadata;
  const usage = usageMetadata?.usage;
  const contentTokens = usageMetadata?.contentTokens;
  const preferences = settings.value.uiPreferences;
  const addCount = (
    id: string,
    icon: Component,
    count: number,
    description: string
  ) =>
    stats.push({
      id,
      type: "token",
      icon,
      value: formatCount(count),
      description,
    });

  if (preferences.showCharCount && (props.charCount ?? 0) > 0) {
    stats.push({
      id: "characters",
      type: "char",
      icon: CaseSensitive,
      value: formatCount(props.charCount!),
      description: `字数：${exactNumber(props.charCount!)} 字`,
    });
  }

  if (preferences.showTokenCount && usage) {
    const usageNote = usageMetadata?.usageIncomplete
      ? "；已收到的用量，统计尚未完整"
      : usage.providerUsageStatus === "partial"
        ? "；接口仅报告了部分用量"
        : "";
    const output = contentTokens ?? usage.completionTokens;
    const total =
      contentTokens !== undefined
        ? usage.promptTokens + contentTokens
        : usage.totalTokens;
    const totalDescription = `Token 总计：${exactNumber(total)}${usageNote}`;
    const details = usage.promptTokensDetails;
    const reported = Object.keys(usage.reportedUsageFields ?? {});
    const hasInput =
      usage.providerUsageStatus !== "partial" ||
      reported.some((key) =>
        /^(prompt_tokens|input_tokens|promptTokenCount)$/.test(key)
      );
    const hasOutput =
      usage.providerUsageStatus !== "partial" ||
      reported.some((key) =>
        /^(completion_tokens|output_tokens|candidatesTokenCount)$/.test(key)
      );
    if (hasInput)
      addCount(
        "input",
        ArrowUpToLine,
        usage.promptTokens,
        `输入：${exactNumber(usage.promptTokens)} tokens；${totalDescription}`
      );
    if (details?.cachedTokens !== undefined && details.cachedTokens > 0) {
      addCount(
        "cache-read",
        Database,
        details.cachedTokens,
        `缓存读取：${exactNumber(details.cachedTokens)} tokens（计入输入）`
      );
    }
    if (
      details?.cacheWriteTokens !== undefined &&
      details.cacheWriteTokens > 0
    ) {
      const creationDetails = [
        details.cacheWrite5mTokens !== undefined
          ? `5 分钟：${exactNumber(details.cacheWrite5mTokens)} tokens`
          : undefined,
        details.cacheWrite30mTokens !== undefined
          ? `30 分钟：${exactNumber(details.cacheWrite30mTokens)} tokens`
          : undefined,
        details.cacheWrite12hTokens !== undefined
          ? `12 小时：${exactNumber(details.cacheWrite12hTokens)} tokens`
          : undefined,
        details.cacheWrite1hTokens !== undefined
          ? `1 小时：${exactNumber(details.cacheWrite1hTokens)} tokens`
          : undefined,
      ].filter(Boolean);
      addCount(
        "cache-write",
        DatabaseZap,
        details.cacheWriteTokens,
        [
          `缓存创建：${exactNumber(details.cacheWriteTokens)} tokens（计入输入）`,
          ...creationDetails,
        ].join("；")
      );
    }
    if (hasOutput)
      addCount(
        "output",
        ArrowDownToLine,
        output,
        `输出：${exactNumber(output)} tokens；${totalDescription}`
      );
    if (usageMetadata?.usageIncomplete) {
      stats.push({
        id: "usage-status",
        type: "token",
        icon: Timer,
        value: ["waiting", "generating"].includes(usageSource.status)
          ? "统计中"
          : "部分用量",
        description: "显示接口已报告的累计用量，完整用量以响应结束时的报告为准",
      });
    }
  } else if (preferences.showTokenCount && contentTokens !== undefined) {
    addCount(
      "content",
      Coins,
      contentTokens,
      `本条消息：${exactNumber(contentTokens)} tokens`
    );
  }

  if (
    props.message.role !== "assistant" ||
    !metadata ||
    !(props.screenshotMode || preferences.showPerformanceMetrics)
  )
    return stats;

  const tokensPerSecond =
    metadata.tokensPerSecond ??
    getMessagePerformanceMetadata(metadata).tokensPerSecond;
  if (tokensPerSecond !== undefined && Number.isFinite(tokensPerSecond)) {
    stats.push({
      id: "speed",
      type: "performance",
      icon: Gauge,
      value: `${tokensPerSecond} t/s`,
      description: `生成速度：每秒 ${tokensPerSecond} tokens`,
    });
  }
  if (
    metadata.requestStartTime !== undefined &&
    metadata.firstTokenTime !== undefined
  ) {
    const latency = Math.max(
      0,
      metadata.firstTokenTime - metadata.requestStartTime
    );
    const value =
      latency >= 1000 ? `${(latency / 1000).toFixed(2)}s` : `${latency}ms`;
    stats.push({
      id: "latency",
      type: "performance",
      icon: Zap,
      value,
      description: `首字延迟（TTFT）：${value}`,
    });
  }
  if (
    metadata.requestStartTime !== undefined &&
    metadata.requestEndTime !== undefined
  ) {
    const value = `${(Math.max(0, metadata.requestEndTime - metadata.requestStartTime) / 1000).toFixed(1)}s`;
    stats.push({
      id: "duration",
      type: "performance",
      icon: Timer,
      value,
      description: `总耗时：${value}`,
    });
  }
  return stats;
});
</script>

<template>
  <div v-if="statistics.length" class="message-meta-summary chat-message-stats">
    <el-tooltip
      v-for="stat in statistics"
      :key="stat.id"
      :content="stat.description"
      :trigger="['hover', 'focus']"
      :show-after="250"
      :disabled="screenshotMode"
      placement="top"
    >
      <span
        class="stat-item"
        :class="
          stat.type === 'performance' ? 'performance-stats' : 'usage-info'
        "
        :data-meta-type="stat.type"
        :data-stat="stat.id"
        role="img"
        :aria-label="stat.description"
        :tabindex="screenshotMode ? undefined : 0"
      >
        <component :is="stat.icon" :size="13" aria-hidden="true" />
        <span aria-hidden="true">{{ stat.value }}</span>
      </span>
    </el-tooltip>
  </div>
</template>

<style scoped>
.message-meta-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 10px;
  color: var(--text-color-light);
  font-size: 12px;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
}

.stat-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-radius: 3px;
  white-space: nowrap;
  cursor: default;
}

.stat-item svg {
  flex-shrink: 0;
}

.stat-item:hover,
.stat-item:focus-visible {
  color: var(--text-color);
}

.stat-item:focus-visible {
  outline: 1px solid var(--primary-color);
  outline-offset: 2px;
}
</style>
