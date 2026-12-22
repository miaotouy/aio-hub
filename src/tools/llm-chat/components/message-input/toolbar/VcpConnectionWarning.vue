<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { Unplug } from "lucide-vue-next";
import { ElTooltip } from "element-plus";
import type { ChatAgent } from "@/shared/agents/types";
import { someEnabledPresetText } from "@/shared/chat/preset-content";
import {
  readVcpEnvironmentConfig,
  readVcpMemoryConfig,
  VCP_MODULE_ID,
} from "@/shared/vcp/agent-contribution";
import { vcpMemoryDirective } from "@/shared/vcp/memory";
import { useToolsStore } from "@/stores/tools";
import { useVcpStore } from "@/tools/vcp-connector/stores/vcpConnectorStore";
import { useVcpRuntimeStore } from "@/tools/vcp-connector/stores/vcpRuntimeStore";
import { customMessage } from "@/utils/customMessage";

const props = defineProps<{
  agent?: ChatAgent;
  vcpChannel: boolean;
  isDetached?: boolean;
}>();
const vcp = useVcpStore();
const runtime = useVcpRuntimeStore();
const tools = useToolsStore();
const router = useRouter();
const pending = ref(false);

// Read bindings rather than the live catalog: offline tools have already been removed from it.
const usesBridge = computed(() => {
  const agent = props.agent;
  if (!agent) return false;
  const config = agent.toolCallConfig;
  if (
    config?.enabled &&
    Object.entries(config.toolToggles ?? {}).some(
      ([id, enabled]) => enabled && id.startsWith("vcp:")
    )
  )
    return true;
  const module = agent.moduleConfig?.[VCP_MODULE_ID];
  return (
    readVcpMemoryConfig(module).enabled ||
    readVcpEnvironmentConfig(module).enabled ||
    someEnabledPresetText(
      agent.presetMessages ?? [],
      agent.presetGroups ?? [],
      (text) => vcpMemoryDirective.test(text)
    )
  );
});

const issue = computed(() => {
  if (
    (!props.vcpChannel && !usesBridge.value) ||
    !vcp.settingsReady ||
    !runtime.snapshot
  )
    return;
  const { endpoints, connection, distributed } = runtime.snapshot;
  const { wsUrl, mode } = vcp.savedConfig;
  if (!wsUrl) return { label: "VCP 连接器尚未配置", setup: true };
  if (mode === "observer" && usesBridge.value && !props.vcpChannel)
    return { label: "VCP 工具需要启用分布式连接", setup: true };
  const status =
    mode === "observer" ? connection.status : endpoints.distributed;
  if (status === "connecting") return;
  if (status !== "connected")
    return {
      label:
        connection.status === "connected"
          ? "VCP 分布式节点已断开"
          : "VCP 连接器已断开",
    };
  if (usesBridge.value && distributed.bridgeStatus === "error")
    return { label: "VCP 工具列表加载失败", refresh: true };
});
const hint = computed(() => {
  const problem = issue.value;
  if (!problem) return "";
  const action = problem.setup
    ? props.isDetached
      ? "请在主窗口检查连接器"
      : "打开连接器"
    : problem.refresh
      ? "重新加载"
      : "重新连接";
  return `${problem.label}，${action}`;
});
async function recover() {
  const problem = issue.value;
  if (!problem || pending.value) return;
  if (problem.setup) {
    if (props.isDetached) return customMessage.info(hint.value);
    tools.openTool("/vcp-connector");
    return router.push("/vcp-connector");
  }
  pending.value = true;
  try {
    // Fill missing endpoints while preserving any live monitor and tool calls.
    const ok = problem.refresh
      ? await runtime.command("refreshBridge")
      : await vcp.connect();
    if (!ok)
      customMessage.error(
        vcp.settingsError || runtime.error || "请在 VCP 连接器中检查连接设置"
      );
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <ElTooltip v-if="issue" placement="top" :content="hint" :show-after="200">
    <button
      class="vcp-warning"
      type="button"
      :aria-label="hint"
      :disabled="pending"
      @click="recover"
    >
      <Unplug :size="16" aria-hidden="true" />
    </button>
  </ElTooltip>
</template>

<style scoped>
.vcp-warning {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  color: var(--el-color-warning);
  background: color-mix(in srgb, currentColor 10%, transparent);
  cursor: pointer;
}
.vcp-warning:hover,
.vcp-warning:focus-visible {
  background: color-mix(in srgb, currentColor 20%, transparent);
}
</style>
