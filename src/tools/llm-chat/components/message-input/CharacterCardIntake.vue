<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onBeforeUnmount, shallowRef } from "vue";
import { customMessage } from "@/utils/customMessage";
import BaseDialog from "@/components/common/BaseDialog.vue";
import {
  ImportAgentDialog,
  useAgentImport,
} from "@/tools/agent-manager/composables/useAgentImport";
import {
  splitCharacterCards,
  type ChatCharacterCard,
} from "../../services/chatCharacterCards";

const {
  importLoading,
  importPreflightResult,
  importFiles,
  closeImport,
  confirmImport,
} = useAgentImport();
type Choice = "import" | "attach" | "cancel";
const pending = shallowRef<{
  cards: ChatCharacterCard[];
  resolve: (choice: Choice) => void;
}>();
let disposed = false;

function choose(choice: Choice) {
  pending.value?.resolve(choice);
  pending.value = undefined;
}

onBeforeUnmount(() => {
  disposed = true;
  choose("cancel");
});

async function selectAttachments<T extends string | File>(
  sources: T[]
): Promise<T[]> {
  const { cards, ordinary } = await splitCharacterCards(sources);
  if (disposed) return [];
  if (!cards.length) return sources;
  if (pending.value || importLoading.value || importPreflightResult.value) {
    customMessage.warning("请先处理当前角色卡，再添加其他角色卡");
    return ordinary;
  }
  const choice = await new Promise<Choice>((resolve) => {
    pending.value = { cards, resolve };
  });
  if (disposed) return [];
  if (choice === "import") void importFiles(cards.map((card) => card.file));
  return choice === "attach" ? sources : ordinary;
}

defineExpose({ selectAttachments });
</script>

<template>
  <BaseDialog
    v-if="pending"
    :model-value="true"
    title="检测到角色卡"
    width="460px"
    @close="choose('cancel')"
  >
    <ul class="card-files">
      <li v-for="(card, index) in pending.cards" :key="index">
        <div class="card-heading">
          <strong>{{ card.name }}</strong>
          <el-tag size="small" effect="plain">{{ card.format }}</el-tag>
        </div>
        <span>{{ card.filename }}</span>
      </li>
    </ul>
    <template #footer>
      <div class="card-actions">
        <el-button @click="choose('cancel')">取消</el-button>
        <el-button @click="choose('attach')">作为附件添加</el-button>
        <el-button type="primary" @click="choose('import')"
          >导入智能体</el-button
        >
      </div>
    </template>
  </BaseDialog>
  <ImportAgentDialog
    v-if="importPreflightResult"
    visible
    :preflight-result="importPreflightResult"
    :loading="importLoading"
    @confirm="confirmImport"
    @update:visible="closeImport"
  />
</template>

<style scoped>
.card-files {
  display: grid;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-wrap: anywhere;
}
.card-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.card-files li > span {
  display: block;
  margin-top: 4px;
  color: var(--el-text-color-secondary);
  font-size: var(--el-font-size-small);
}
.card-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.card-actions .el-button {
  margin: 0;
}
</style>
