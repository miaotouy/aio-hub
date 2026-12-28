<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref } from "vue";
import { openLibraryTrash, processTrash } from "@/services/imageLibrary";
import type { batchReceipt } from "@/shared/agents/library";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
const props = defineProps<{ receipt: ReturnType<typeof batchReceipt> }>();
const errors = createModuleErrorHandler("AssetRecoveryReceipt");
const busy = ref(false);
const done = ref(false);
const left = ref(props.receipt.count);
function details() {
  openLibraryTrash(props.receipt.library_id, props.receipt.batch_id);
}
async function undo() {
  if (busy.value) return;
  busy.value = true;
  try {
    const result = await processTrash({
      id: props.receipt.batch_id,
      library: props.receipt.library_id,
    });
    left.value = result.remaining;
    done.value = result.remaining === 0;
    if (result.errors.length) customMessage.warning(result.errors[0].reason);
    if (result.remaining) details();
  } catch (error) {
    errors.error(error, "请在最近删除中检查素材状态");
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div class="asset-recovery" @click.stop>
    <span
      >{{ receipt.library_name }} ·
      {{ done ? "已恢复" : left + " 项移入最近删除" }}</span
    >
    <template v-if="!done">
      <span>{{ new Date(receipt.expires_at).toLocaleDateString() }} 清理</span>
      <el-button link type="primary" :loading="busy" @click="undo"
        >撤销</el-button
      >
      <el-button link type="primary" @click="details">查看详情</el-button>
    </template>
  </div>
</template>
<style scoped>
.asset-recovery {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  font-size: 13px;
  background: var(--card-bg);
}
</style>
