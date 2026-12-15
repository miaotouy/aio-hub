<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useVcpDistributedStore } from "@/tools/vcp-connector/stores/vcpDistributedStore";
import { bridgeMethodName, isBridgeCommandDisabled } from "@/shared/vcp/bridge";
import { useChatAreaContext } from "../../composables/useChatAreaContext";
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
const bridge = useVcpDistributedStore();
const { handleEditAgent } = useChatAreaContext();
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
  const setup = (text: string, action = "检查连接器") => ({
    text,
    action,
    run: connect,
  });
  if (!runtime.snapshot || runtime.error) return setup("VCP 接入进度待确认");
  const { distributed, connection } = runtime.snapshot;
  if (!connected.value)
    return connection.status === "connected"
      ? setup("监控已连接，请检查分布式节点")
      : setup("还没连接 VCP", "去连接");
  const { enableBridge, disabledBridgeToolIds: disabled } = bridge.savedConfig;
  if (
    !bridge.settingsReady ||
    bridge.settingsError ||
    distributed.bridgeStatus !== "ready" ||
    !enableBridge
  )
    return setup("已连接，请检查工具桥接", "检查桥接");
  const diary = distributed.bridgeManifests.find((m) => m.name === "DailyNote");
  if (!diary) return setup("已连接，工具清单里还没有 DailyNote", "检查桥接");
  const commands = diary.capabilities.invocationCommands;
  const writers = commands.flatMap((c) => {
    const method = bridgeMethodName(c, commands);
    if (
      !method ||
      (c.invocation?.command || c.command || method).toLowerCase() !==
        "create" ||
      isBridgeCommandDisabled(disabled, diary.name, c, method)
    )
      return [];
    return [method];
  });
  if (
    diary.agentCallable === false ||
    disabled.includes(diary.name) ||
    !writers.length
  )
    return setup("请在连接器中检查 DailyNote 的新建日记方法", "检查桥接");
  const config =
    props.agentId && agents.getAgentById(props.agentId)?.toolCallConfig;
  if (
    !config ||
    !config.enabled ||
    !(config.toolToggles?.["vcp:DailyNote"] ?? config.defaultToolEnabled) ||
    !writers.some(
      (method) => config.methodToggles?.["vcp:DailyNote_" + method] !== false
    )
  )
    return {
      text: "请为 Nova 开启日记工具和新建方法",
      action: "设置日记工具",
      run: () => handleEditAgent({ sectionId: "abilities.tools" }),
    };
  return { text: "已连接，Nova 可以新建日记", action: "试记一篇", run: draft };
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
    <strong>{{ progress.text }}</strong>
    <div class="actions">
      <el-button
        v-if="!connected || expanded"
        link
        @click="expanded = !expanded"
        >{{ expanded ? "收起手册" : "还没安装 · 查看手册" }}</el-button
      >
      <el-button link type="primary" @click="progress.run()">{{
        progress.action
      }}</el-button>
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
