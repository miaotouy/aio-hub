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

<template>
  <VcpDailyNoteNode
    v-if="dailyNote"
    :node-id="nodeId"
    :note="dailyNote"
    :closed="closed"
    :is-pending="isPending"
    :tool-display="displayContext"
    :disclosure-path="disclosurePath"
    :generation-meta="generationMeta"
  >
    <template #actions>
      <button
        type="button"
        class="copy-action"
        :class="{ 'is-copied': copied }"
        :aria-label="copied ? '已复制' : '复制日记调用'"
        @click="copyContent"
      >
        <Check v-if="copied" :size="14" />
        <Copy v-else :size="14" />
      </button>
    </template>
  </VcpDailyNoteNode>
  <div v-else class="vcp-tool-node">
    <div class="tool-summary-row">
      <button
        type="button"
        class="vcp-header inline-summary"
        :aria-expanded="!isCollapsed"
        @click="toggleCollapse"
      >
        <ChevronRight class="summary-chevron" :size="16" aria-hidden="true" />
        <component
          :is="statusIcon"
          :size="14"
          :class="{ spinning: isExecuting }"
          aria-hidden="true"
        />
        <span class="tool-name">{{ tool_name || "Unknown Tool" }}</span>
        <span
          v-if="isResult"
          :class="{
            'success-text': resultStatus === 'success',
            'error-text': resultStatus === 'error',
          }"
        >
          {{
            resultStatus === "success"
              ? "成功"
              : resultStatus === "error"
                ? "失败"
                : "已返回"
          }}
        </span>
        <span v-else-if="command && !commandInDetails" class="command-name">{{
          command
        }}</span>
        <span v-if="maid" class="summary-meta">{{ maid }}</span>
        <span v-if="errorSummary" class="error-text">{{ errorSummary }}</span>
        <span
          v-if="!closed"
          :class="isExecuting ? 'pending-text' : 'error-text'"
          >{{ isExecuting ? "调度中" : "内容生成中断" }}</span
        >
        <el-tooltip
          v-if="fenceError"
          :content="fenceError"
          placement="top"
          :show-after="200"
        >
          <span class="warning-text">围栏格式错误 · 已修复显示</span>
        </el-tooltip>
        <span
          v-if="context?.showTokenCount?.value"
          class="summary-meta token-info"
        >
          {{ raw.length }} 字 / ~{{ tokenCount }} tokens
        </span>
      </button>
      <el-tooltip
        :content="copied ? '已复制' : '复制调用详情'"
        :show-after="300"
      >
        <button
          type="button"
          class="copy-action"
          :class="{ 'is-copied': copied }"
          :aria-label="copied ? '已复制' : '复制调用详情'"
          @click.stop="copyContent"
        >
          <Check v-if="copied" :size="14" />
          <Copy v-else :size="14" />
        </button>
      </el-tooltip>
    </div>

    <div
      ref="body"
      v-show="!isCollapsed"
      class="vcp-content inline-details"
      :class="{ 'capture-expanded': forcedCollapse === false }"
      @scroll.passive="rememberScroll"
    >
      <!-- 结果内容 -->
      <div v-if="isResult && resultContent" class="vcp-body result-body">
        <div class="result-label">返回内容</div>
        <div v-if="parsedJson" class="result-json">
          <el-table
            v-if="isJsonArray"
            :data="parsedJson"
            size="small"
            border
            stripe
            style="width: 100%"
            class="vcp-json-table"
          >
            <el-table-column
              v-for="key in tableColumns"
              :key="key"
              :prop="key"
              :label="key"
              show-overflow-tooltip
            />
          </el-table>
          <div v-else class="json-object-view">
            <div v-for="(val, key) in parsedJson" :key="key" class="json-row">
              <span class="json-key">{{ key }}:</span>
              <span class="json-val">{{ formatJsonVal(val) }}</span>
            </div>
          </div>
        </div>
        <div v-else class="result-text">
          {{ resultContent }}
          <span v-if="!closed" class="streaming-cursor"></span>
        </div>
      </div>

      <!-- 参数列表 -->
      <div v-if="displayArgs.length" class="vcp-body">
        <div class="args-list">
          <div
            v-for="([key, value], index) in displayArgs"
            :key="key"
            class="arg-item"
          >
            <span class="arg-key">{{ key }}:</span>
            <span
              class="arg-value"
              :class="{ 'command-value': key === 'command' }"
            >
              {{ value
              }}<span
                v-if="!closed && index === displayArgs.length - 1"
                class="streaming-cursor"
              ></span>
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { getBrowserClipboard } from "@/platform/browser";

import { useVcpDisclosure } from "../../composables/useVcpDisclosure";
import {
  resolveToolDisplay,
  type ToolDisplayContext,
} from "@/shared/chat/tool-display";
import { toolCatalog } from "@/services/tool-catalog";
import { vcpDisplayIdentity } from "../../utils/vcpDisplayIdentity";
import { normalizeToolStatus } from "@/utils/vcpToolSummary";
import { ref, computed, inject, watch } from "vue";
import { useThrottleFn } from "@vueuse/core";
import {
  Settings,
  Loader2,
  ChevronRight,
  Copy,
  Check,
  CheckCircle2,
  AlertCircle,
} from "lucide-vue-next";
import { customMessage } from "@/utils/customMessage";
import {
  RICH_TEXT_CONTEXT_KEY,
  type RichTextContext,
} from "../../../../shared/rich-text/types";
import { calculatorProxy } from "@/tools/token-calculator/worker/calculator.proxy";
import VcpDailyNoteNode from "./VcpDailyNoteNode.vue";
import { resolveDailyNoteDisplay } from "../../utils/vcpDailyNote";

const props = withDefaults(
  defineProps<{
    nodeId?: string;
    toolDisplay?: ToolDisplayContext;
    disclosurePath?: string;
    tool_name: string;
    pendingIdentity?: "tool_name" | "command";
    command: string;
    maid?: string;
    args: Record<string, string>;
    closed: boolean;
    raw: string;
    collapsedByDefault?: boolean;
    isResult?: boolean;
    status?: string;
    resultContent?: string;
    isPending?: boolean;
    fenceError?: string;
    generationMeta?: {
      modelId?: string;
      [key: string]: any;
    };
  }>(),
  { collapsedByDefault: undefined }
);

const context = inject<RichTextContext>(RICH_TEXT_CONTEXT_KEY);
const indexedCommands = computed(() =>
  Object.keys(props.args).some((key) => /^command\d+$/.test(key))
);
const dailyNote = computed(() =>
  props.fenceError || props.pendingIdentity || indexedCommands.value
    ? null
    : resolveDailyNoteDisplay(props)
);

const displayContext = computed(
  () => props.toolDisplay ?? context?.toolDisplay?.value
);
const copied = ref(false);
const tokenCount = ref<number>(0);

// 判断是否正在执行中
const isExecuting = computed(() => {
  // 如果已经闭合（执行完毕），则肯定不在执行中
  if (props.closed) return false;
  // 流结束后，最终解析与 AST 提交仍可能在排队；待解析节点继续显示调度状态。
  if (context?.isStreaming && !context.isStreaming.value && !props.isPending)
    return false;
  // 如果还在流式传输中，且未闭合，则认为正在执行
  return true;
});

const resultStatus = computed(() => normalizeToolStatus(props.status ?? ""));

const statusIcon = computed(() => {
  if (isExecuting.value) return Loader2;
  if (props.fenceError) return AlertCircle;
  // 未闭合且不在执行中，说明是内容中断
  if (!props.closed) return AlertCircle;
  if (props.isResult) {
    if (resultStatus.value === "success") return CheckCircle2;
    if (resultStatus.value === "error") return AlertCircle;
  }
  return Settings;
});

// VCP 的 command 既可表示操作名，也可携带完整脚本。
const isScriptTool = computed(
  () =>
    props.tool_name.trim().replace(/^vcp:/, "") === "ServerPowerShellExecutor"
);
const commandInDetails = computed(
  () =>
    !props.isResult &&
    !!props.command &&
    (isScriptTool.value || !/^[\p{L}\p{N}_.:-]{1,40}$/u.test(props.command))
);
const displayArgs = computed(() => {
  const entries = Object.entries(props.args);
  if (commandInDetails.value) entries.unshift(["command", props.command]);
  return entries;
});

const parsedJson = computed(() => {
  if (!props.resultContent) return null;
  let trimmed = props.resultContent.trim();

  // 处理 "执行错误: " 或 "执行成功: " 等前缀的情况
  const prefixes = ["执行错误:", "执行错误：", "执行成功:", "执行成功："];
  for (const prefix of prefixes) {
    if (trimmed.startsWith(prefix)) {
      trimmed = trimmed.substring(prefix.length).trim();
      break;
    }
  }

  if (!(
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  )) {
    return null;
  }
  try {
    return JSON.parse(trimmed);
  } catch (e) {
    return null;
  }
});

const isJsonArray = computed(() => Array.isArray(parsedJson.value));

const tableColumns = computed(() => {
  if (!isJsonArray.value || !parsedJson.value.length) return [];
  // 提取所有对象的键作为列
  const keys = new Set<string>();
  parsedJson.value.forEach((item: any) => {
    if (item && typeof item === "object") {
      Object.keys(item).forEach((k) => keys.add(k));
    }
  });
  return Array.from(keys);
});

const formatJsonVal = (val: any) => {
  if (val === null) return "null";
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
};

const policy = computed(() => {
  const display = displayContext.value;
  if (!display)
    return {
      collapsed:
        props.isResult ||
        (props.collapsedByDefault ??
          context?.defaultToolCallCollapsed?.value ??
          false),
      showError: false,
    };
  // Old receipts carry a display label, without a registered tool/method pair.
  const hasMethod =
    !props.pendingIdentity &&
    !props.fenceError &&
    !indexedCommands.value &&
    !isScriptTool.value;
  const identity =
    !props.isResult &&
    props.pendingIdentity !== "tool_name" &&
    display.agent?.tools
      ? vcpDisplayIdentity(
          props.tool_name.trim(),
          hasMethod ? props.command.trim() : undefined,
          toolCatalog.list(),
          display.agent.tools
        )
      : {};
  return resolveToolDisplay(display, {
    kind: "tool",
    ...identity,
    failed:
      (props.isResult && resultStatus.value === "error") ||
      !!props.fenceError ||
      (!props.closed && !isExecuting.value),
  });
});
const {
  collapsed: isCollapsed,
  forcedCollapse,
  toggle: toggleCollapse,
  body,
  rememberScroll,
} = useVcpDisclosure(
  () => props.nodeId,
  () => props.disclosurePath,
  () => (props.isResult ? "result" : "tool"),
  () => policy.value.collapsed
);
const errorSummary = computed(() => {
  if (
    forcedCollapse.value !== undefined ||
    !policy.value.showError ||
    !isCollapsed.value ||
    resultStatus.value !== "error"
  )
    return "";
  const result = parsedJson.value;
  const message = [
    result?.error?.message,
    result?.error,
    result?.message,
    props.resultContent,
  ].find(
    (value): value is string => typeof value === "string" && !!value.trim()
  );
  if (!message) return "";
  const text = message.trim().replace(/\s+/g, " ");
  return text.length > 160 ? text.slice(0, 159) + "…" : text;
});

/**
 * 计算 Token 数
 */
const updateTokenCount = useThrottleFn(async () => {
  if (!context?.showTokenCount?.value || !props.raw) {
    return;
  }

  try {
    const modelId = props.generationMeta?.modelId || "gpt-4o";
    const result = await calculatorProxy.calculateTokens(props.raw, modelId);
    tokenCount.value = result.count;
  } catch (error) {
    console.warn("[VcpToolNode] Token calculation failed", error);
  }
}, 1000);

// 监听 raw 变化更新 token
watch(
  () => props.raw,
  () => {
    if (context?.showTokenCount?.value) {
      updateTokenCount();
    }
  },
  { immediate: true }
);

// 监听开关变化
watch(
  () => context?.showTokenCount?.value,
  (show) => {
    if (show) {
      updateTokenCount();
    }
  }
);

const copyContent = async () => {
  try {
    await getBrowserClipboard().writeText(props.raw);
    copied.value = true;
    customMessage.success("已复制工具调用原始文本");
    setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch (error) {
    customMessage.error("复制失败");
  }
};
</script>

<style scoped src="./inlineDisclosure.css"></style>

<style scoped>
.tool-summary-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.vcp-header {
  flex: 1;
  flex-wrap: wrap;
  row-gap: 2px;
  overflow-wrap: anywhere;
}

.tool-name {
  font-weight: 500;
}

.command-name,
.token-info {
  font-family: var(--el-font-family-mono, monospace);
}

.command-name,
.summary-meta {
  font-size: 0.9em;
}

.token-info {
  font-variant-numeric: tabular-nums;
}

.success-text,
.copy-action.is-copied {
  color: var(--el-color-success);
}

.error-text {
  color: var(--el-color-danger);
}

.warning-text {
  color: var(--el-color-warning);
}

.pending-text {
  color: var(--el-color-primary);
}

.copy-action {
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--text-color-light);
  cursor: pointer;
}

@media (hover: hover) {
  .tool-summary-row:not(:hover):not(:focus-within)
    .copy-action:not(.is-copied) {
    opacity: 0;
  }
}

.copy-action:hover {
  background: var(--el-fill-color-light);
  color: var(--text-color);
}

.copy-action:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}

.vcp-content {
  max-height: 600px;
  overflow: auto;
  font-size: 13px;
  line-height: 1.6;
}

.vcp-content:empty {
  display: none;
}

.vcp-content.capture-expanded {
  max-height: none;
}

.vcp-body + .vcp-body {
  margin-block-start: 4px;
}

.result-label {
  margin-block-end: 4px;
}

.result-label,
.arg-key,
.json-key {
  color: var(--text-color-light);
}

.result-text,
.arg-value {
  white-space: pre-wrap;
}

.result-text,
.arg-item,
.json-row {
  overflow-wrap: anywhere;
}

.vcp-json-table {
  --el-table-border-color: var(--border-color);
  --el-table-header-bg-color: var(--el-fill-color-light);
}

.args-list,
.json-object-view {
  display: grid;
  grid-template-columns: fit-content(30%) minmax(0, 1fr);
  gap: 4px 12px;
}

.arg-item,
.json-row {
  display: contents;
}

.arg-key,
.command-value {
  font-family: var(--el-font-family-mono, monospace);
}

.streaming-cursor {
  display: inline-block;
  width: 2px;
  height: 1em;
  margin-inline-start: 2px;
  vertical-align: text-bottom;
  background: var(--primary-color);
}
</style>
