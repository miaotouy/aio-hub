<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { useToolsStore } from "@/stores/tools";
import { useVcpRuntimeStore } from "@/tools/vcp-connector/stores/vcpRuntimeStore";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";
import { useMessageInputStore } from "../../stores/messageInputStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { openUrl } from "@/platform/native/opener";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import manual from "../../../../../docs/user-guide/tools/vcp-connector.md?raw";
const props = defineProps<{ agentId?: string }>();
const { currentAgentId } = useLlmChatUiState();
const agents = useAgentStore();
const runtime = useVcpRuntimeStore();
const router = useRouter(),
  tools = useToolsStore();
const errors = createModuleErrorHandler("NovaDiaryGuide");
const dismissed = ref(false),
  expanded = ref(false);
const steps =
  manual
    .split("### Nova 的第一篇日记")[1]
    ?.split("### ")[0]
    .trim()
    .split("\n")
    .filter(Boolean) ?? [];
const connected = computed(
  () => runtime.snapshot?.distributed.status === "connected"
);
const progress = computed(() => {
  if (!runtime.snapshot || runtime.error) return "VCP 接入进度待确认";
  const { distributed, connection } = runtime.snapshot;
  if (!connected.value)
    return connection.status === "connected"
      ? "监控已连接，请检查分布式节点"
      : "还没连接 VCP";
  if (distributed.bridgeStatus !== "ready") return "已连接，请检查工具桥接";
  if (
    !distributed.bridgeManifests.some(
      (m) => m.name === "DailyNote" && m.agentCallable !== false
    )
  )
    return "已连接，工具清单里还没有 DailyNote";
  const config =
    props.agentId && agents.getAgentById(props.agentId)?.toolCallConfig;
  return config &&
    config.enabled &&
    (config.toolToggles?.["vcp:DailyNote"] ?? config.defaultToolEnabled)
    ? "已连接，发现日记工具 DailyNote"
    : "已发现 DailyNote，请在智能体设置里开启日记工具";
});
function connect() {
  tools.openTool("/vcp-connector");
  void router.push("/vcp-connector");
}
function draft() {
  const input = useMessageInputStore();
  const prefix =
    "Nova，帮我试记第一篇日记。先给我看草稿，等我确认再写入。内容：";
  if (!input.inputText.startsWith(prefix))
    input.inputText = prefix + input.inputText;
  dismissed.value = true;
}
async function openProject() {
  try {
    await openUrl("https://github.com/lioensky/VCPToolBox");
  } catch (error) {
    errors.error(error, "打开 VCPToolBox 项目主页失败");
  }
}
</script>
<template>
  <div
    v-if="!dismissed && agentId && agentId === currentAgentId"
    class="diary-guide"
  >
    <strong>{{ progress }}</strong>
    <div class="actions">
      <el-button
        v-if="!connected || expanded"
        link
        @click="expanded = !expanded"
        >{{ expanded ? "收起手册" : "还没安装 · 查看手册" }}</el-button
      >
      <el-button link @click="connect">{{
        connected ? "检查连接器" : "去连接"
      }}</el-button>
      <el-button link type="primary" @click="draft">试记一篇</el-button>
      <el-button link @click="dismissed = true">以后再说</el-button>
    </div>
    <div v-if="expanded">
      <p v-for="step in steps" :key="step">{{ step }}</p>
      <el-button link type="primary" @click="openProject"
        >打开 VCPToolBox 项目主页</el-button
      >
    </div>
  </div>
</template>
<style scoped>
.diary-guide {
  margin-top: 12px;
  padding: 12px 0 4px;
  border-top: 1px solid var(--border-color);
  font-size: 13px;
  line-height: 1.65;
}
.actions {
  display: flex;
  gap: 6px 14px;
  flex-wrap: wrap;
  margin-top: 6px;
}
.actions .el-button {
  margin: 0;
  font-size: 13px;
}
p {
  margin: 8px 0;
}
</style>
