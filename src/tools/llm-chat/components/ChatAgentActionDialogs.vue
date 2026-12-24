<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from "vue";
import type { AgentEditData, ChatAgent } from "@/shared/agents/types";
import { useAgentManagementActions } from "@/tools/agent-manager/composables/useAgentManagementActions";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { customMessage } from "@/utils/customMessage";
import { useLlmChatUiState } from "../composables/ui/useLlmChatUiState";

const props = defineProps<{ editCurrent?: () => void }>();
const agentStore = useAgentStore();
const { selectAgent } = useLlmChatUiState();
const ExportAgentDialog = defineAsyncComponent(
  () =>
    import("@/tools/agent-manager/components/management/ExportAgentDialog.vue")
);
const AgentPresetUpdatesDialog = defineAsyncComponent(
  () =>
    import("@/tools/agent-manager/components/management/AgentPresetUpdatesDialog.vue")
);
const EditAgentDialog = defineAsyncComponent(
  () =>
    import("@/tools/agent-manager/components/management/EditAgentDialog.vue")
);
const AgentUpgradeDialog = defineAsyncComponent(
  () =>
    import("@/tools/agent-manager/components/management/AgentUpgradeDialog.vue")
);

const editDialogVisible = ref(false);
const editDialogMode = ref<"create" | "edit">("create");
const editingAgent = ref<ChatAgent | null>(null);
const editDialogInitialData = ref<Partial<AgentEditData> | null>(null);
const exportTarget = ref<string>();
const {
  handleAgentAction,
  refreshingAgentIds,
  templateTargetId,
  upgradeAgent,
  upgradeDialogVisible,
} = useAgentManagementActions({
  edit: handleEdit,
  exportAgent: (agent) => {
    exportTarget.value = agent.id;
  },
});

const dialogVisible = computed(
  () =>
    editDialogVisible.value ||
    upgradeDialogVisible.value ||
    templateTargetId.value !== undefined ||
    !!exportTarget.value
);

function openPresetEditor(data: Partial<AgentEditData>) {
  editDialogMode.value = "create";
  editingAgent.value = null;
  editDialogInitialData.value = data;
  editDialogVisible.value = true;
}

// 编辑智能体
function handleEdit(agent: ChatAgent) {
  if (props.editCurrent) return props.editCurrent();
  editDialogMode.value = "edit";
  editingAgent.value = agent;
  editDialogInitialData.value = null;

  editDialogVisible.value = true;
}

const handleSaveAgent = async (
  data: AgentEditData,
  options: { silent?: boolean; agentId?: string } = {}
) => {
  if (editDialogMode.value === "edit") {
    const targetId = options.agentId || editingAgent.value?.id;
    if (!targetId) return;

    // 更新模式
    await agentStore.saveAgentFromEditor(data, targetId);
    if (!options.silent) {
      customMessage.success("智能体已更新");
    }
  } else {
    // 创建模式
    const newAgentId = await agentStore.saveAgentFromEditor(
      data,
      options.agentId || `agent-${crypto.randomUUID()}`,
      true
    );
    await agentStore.ensurePresetAssetsImported(newAgentId);
    customMessage.success(`智能体 "${data.name}" 创建成功`);

    // 自动选中新创建的智能体
    selectAgent(newAgentId);
  }
};

defineExpose({
  handleAgentAction,
  refreshingAgentIds,
  openPresetEditor,
  dialogVisible,
});
</script>

<template>
  <!-- 智能体编辑对话框 -->
  <EditAgentDialog
    v-if="editDialogVisible"
    v-model:visible="editDialogVisible"
    :mode="editDialogMode"
    :agent="editingAgent"
    :initial-data="editDialogInitialData"
    :save-agent="handleSaveAgent"
  />

  <AgentPresetUpdatesDialog
    v-if="templateTargetId !== undefined"
    :target-id="templateTargetId"
    @close="templateTargetId = undefined"
    @create="openPresetEditor"
  />
  <AgentUpgradeDialog
    v-if="upgradeDialogVisible && upgradeAgent"
    v-model:visible="upgradeDialogVisible"
    :agent="upgradeAgent"
  />
  <ExportAgentDialog
    v-if="exportTarget"
    visible
    :initial-selection="[exportTarget]"
    @update:visible="!$event && (exportTarget = undefined)"
    @export="agentStore.exportAgents"
  />
</template>
