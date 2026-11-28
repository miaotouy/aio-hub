<script setup lang="ts">
import { computed, ref } from "vue";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { backendChatGenerationClient as client } from "@/services/backend-chat-generation-client";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const chat = useLlmChatStore();
const errors = createModuleErrorHandler("llm-chat/branch-queue");
const busy = ref(false);
const runs = computed(() => {
  const detail = chat.currentSessionDetail;
  if (!detail) return [];
  const leaf = detail.activeLeafId;
  return [...chat.branchQueue.values()].filter(
    (r) =>
      r.sessionId === detail.id &&
      (r.branchAnchorId === (chat.queueBranchOf.get(leaf) ?? leaf) ||
        r.pendingBranch?.targetId === leaf)
  );
});
async function act(
  id: string,
  action: "remove" | "interject" | "wait" | "start",
  inputId?: string
) {
  if (busy.value) return;
  busy.value = true;
  try {
    if (action === "start") await client.start(id);
    else {
      const run = await client.updateQueue({
        id,
        action,
        ...(inputId ? { inputId } : {}),
      });
      const shown = chat.branchQueue.get(id);
      if (shown && shown.revision <= run.revision) {
        if (run.pendingBranch) chat.branchQueue.set(id, run);
        else chat.branchQueue.delete(id);
      }
    }
  } catch (error) {
    errors.handle(error, {
      showToUser: true,
      userMessage: "队列操作失败，请查看当前状态",
    });
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <section
    v-if="runs.length"
    class="branch-queue"
    aria-label="当前分支待发送消息"
  >
    <div v-for="run in runs" :key="run.id" class="queue-group">
      <div class="queue-heading">
        <strong>{{
          run.status === "interrupted"
            ? "发送已中断"
            : run.status === "error"
              ? "发送失败"
              : run.pendingBranch?.claimed
                ? "正在接续"
                : run.pendingBranch?.interject
                  ? "等待工具结束"
                  : "待发送"
        }}</strong>
        <span v-if="run.pendingBranch!.entries.length > 1"
          >{{ run.pendingBranch!.entries.length }} 条合并回复</span
        >
        <template v-if="run.status === 'queued' && !run.pendingBranch?.claimed">
          <button
            v-if="run.awaitingStart"
            :disabled="busy"
            @click="act(run.id, 'start')"
          >
            启动排队回复
          </button>
          <button
            v-else-if="
              (run.pendingBranch?.localHandoff ||
                run.pendingBranch?.remoteHandoff) &&
              run === runs.find((r) => r.status === 'queued')
            "
            :disabled="busy"
            @click="
              act(run.id, run.pendingBranch?.interject ? 'wait' : 'interject')
            "
          >
            {{
              run.pendingBranch?.interject ? "改为轮末发送" : "下个工具后插话"
            }}
          </button>
        </template>
      </div>
      <div v-if="run.awaitingStart && run.pendingBranch?.stopUnconfirmed">
        服务端未确认停止。请核对上一轮回复后再启动。
      </div>
      <div v-if="run.error" class="queue-error">{{ run.error }}</div>
      <div
        v-for="{ user, preview } in run.pendingBranch!.entries"
        :key="user.id"
        class="queue-row"
      >
        <span :title="preview">{{
          preview ||
          user.attachments?.[0]?.name ||
          user.virtualAttachments?.[0]?.title ||
          "附件消息"
        }}</span>
        <small
          v-if="user.attachments?.length || user.virtualAttachments?.length"
          >附件
          {{
            (user.attachments?.length ?? 0) +
            (user.virtualAttachments?.length ?? 0)
          }}</small
        >
        <button
          v-if="!run.pendingBranch?.claimed || run.status !== 'queued'"
          :disabled="busy"
          @click="act(run.id, 'remove', user.id)"
        >
          {{ run.status === "queued" ? "撤回" : "移除" }}
        </button>
      </div>
    </div>
  </section>
</template>
<style scoped>
.branch-queue {
  max-height: 9rem;
  overflow-y: auto;
  padding: 4px 8px;
  color: var(--text-color-primary);
  border-bottom: var(--border-width) solid var(--border-color);
  font-size: 12px;
}
.queue-heading,
.queue-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
}
.queue-row > span {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.queue-heading strong,
.queue-row small {
  color: var(--text-color-secondary);
}
button {
  margin-left: auto;
  background: transparent;
  color: var(--primary-color);
  border: 0;
  cursor: pointer;
  font: inherit;
}
</style>
