<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import { ChevronRight } from "lucide-vue-next";

const props = defineProps<{ details: Record<string, unknown> }>();
const args = computed(() => {
  const nested = props.details.args;
  return nested && typeof nested === "object" && !Array.isArray(nested)
    ? (nested as Record<string, unknown>)
    : props.details;
});
const command = computed(() => {
  for (const key of ["script", "command", "code"]) {
    if (typeof args.value[key] === "string" && args.value[key])
      return args.value[key] as string;
  }
  if (typeof args.value.executable === "string") {
    // JSON quoting keeps argument boundaries visible; this is a display only.
    const argv = Array.isArray(args.value.args) ? args.value.args : [];
    return [args.value.executable, ...argv]
      .map((value) => JSON.stringify(value))
      .join(" ");
  }
  return "";
});
const preview = computed(() =>
  command.value
    ? command.value.replace(/\s+/g, " ").trim()
    : Object.entries(args.value)
        .map(
          ([key, value]) =>
            `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`
        )
        .join(" · ")
);
const contextRows = computed(() =>
  [
    ["executable", "执行程序"],
    ["shell", "Shell"],
    ["cwd", "工作目录"],
    ["language", "脚本语言"],
  ].flatMap(([key, label]) =>
    typeof args.value[key] === "string" && args.value[key]
      ? [{ label, value: args.value[key] as string }]
      : []
  )
);
</script>

<template>
  <details class="request-details">
    <summary class="details-summary">
      <ChevronRight :size="14" class="details-chevron" />
      <span class="details-label">请求详情</span>
      <code class="details-preview" dir="auto">{{ preview || "无参数" }}</code>
    </summary>
    <div class="details-content">
      <template v-if="command">
        <dl v-if="contextRows.length" class="execution-context">
          <div v-for="row in contextRows" :key="row.label">
            <dt>{{ row.label }}</dt>
            <dd>
              <code dir="auto">{{ row.value }}</code>
            </dd>
          </div>
        </dl>
        <div class="command-label">命令 / 脚本</div>
        <pre class="command-content" dir="auto">{{ command }}</pre>
        <details class="raw-details">
          <summary>完整参数</summary>
          <pre>{{ JSON.stringify(details, null, 2) }}</pre>
        </details>
      </template>
      <pre v-else>{{ JSON.stringify(args, null, 2) }}</pre>
    </div>
  </details>
</template>

<style scoped>
.request-details {
  min-width: 0;
  color: var(--text-color-secondary);
  font-size: 12px;
}

.details-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 6px 0;
  cursor: pointer;
  list-style: none;
  border-radius: 4px;
}

.details-summary::-webkit-details-marker {
  display: none;
}

.details-summary:hover {
  color: var(--text-color-primary);
}

.details-summary:focus-visible,
.raw-details > summary:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}

.details-chevron,
.details-label {
  flex-shrink: 0;
}

.request-details[open] > summary .details-chevron {
  transform: rotate(90deg);
}

.details-preview {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--text-color-primary);
}

code,
pre {
  font-family: var(--font-family-mono);
  font-size: 12px;
  background: transparent;
  border: 0;
  padding: 0;
  box-shadow: none;
}

.details-content {
  margin: 4px 0 2px 6px;
  padding: 10px 12px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  background: color-mix(in srgb, var(--text-color) 4%, transparent);
}

pre {
  margin: 0;
  max-height: 240px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.65;
  tab-size: 2;
  color: var(--text-color-primary);
}

.execution-context {
  display: grid;
  gap: 6px;
  margin: 0 0 12px;
  line-height: 1.5;
}

.execution-context > div {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 10px;
}

.execution-context dd {
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--text-color-primary);
}

.command-label {
  margin-bottom: 6px;
}

.raw-details {
  margin-top: 10px;
}

.raw-details > summary {
  width: fit-content;
  cursor: pointer;
}

.raw-details pre {
  margin-top: 8px;
}
</style>
