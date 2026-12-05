<script setup lang="ts">
import { computed, ref } from "vue";
import { useLlmChatStore } from "../../stores/llmChatStore";
import { backendChatGenerationClient as client } from "@/services/backend-chat-generation-client";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useChatInputManager } from "../../composables/input/useChatInputManager";
import { getMessageText } from "@/shared/chat/content";
import AttachmentCard from "../AttachmentCard.vue";
import VirtualTextAttachments from "../VirtualTextAttachments.vue";
import type { ChatInputDraft } from "../../composables/input/useChatInputManager";

const chat = useLlmChatStore();
const errors = createModuleErrorHandler("llm-chat/branch-queue");
const busy = ref(false);
const input = useChatInputManager();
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
  action: "remove" | "restore" | "interject" | "wait" | "start",
  inputId?: string
) {
  if (busy.value) return;
  busy.value = true;
  try {
    const queued = chat.branchQueue.get(id);
    const entry = queued?.pendingBranch?.entries.find(
      (entry) => entry.user.id === inputId
    );
    let restored: Partial<ChatInputDraft> | undefined;
    if (action === "restore") {
      if (!entry || !queued) return;
      await input.ready;
      restored = JSON.parse(
        JSON.stringify({
          text: entry.input?.text ?? getMessageText(entry.user),
          attachments: entry.user.attachments ?? [],
          virtualAttachments:
            entry.input?.virtualAttachments ??
            entry.user.virtualAttachments ??
            [],
          knowledgeReference:
            entry.input?.knowledgeReference ?? entry.user.knowledgeReference,
          temporaryModel: {
            profileId: queued.binding.profileId,
            modelId: queued.binding.modelId,
          },
        })
      );
    }
    if (action === "start") await client.start(id);
    else {
      const run = await client.updateQueue({
        id,
        action: action === "restore" ? "remove" : action,
        ...(inputId ? { inputId } : {}),
      });
      const shown = chat.branchQueue.get(id);
      if (shown && shown.revision <= run.revision) {
        if (run.pendingBranch) chat.branchQueue.set(id, run);
        else chat.branchQueue.delete(id);
      }
      if (restored && queued) {
        input.mergeDraft(queued.sessionId, restored);
        if (input.activeSessionId.value === queued.sessionId)
          input.requestEditorFocus();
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
          <div
            v-else-if="
              (run.pendingBranch?.localHandoff ||
                run.pendingBranch?.remoteHandoff) &&
              run === runs.find((r) => r.status === 'queued')
            "
            class="queue-timing"
            role="group"
            aria-label="发送时机"
          >
            <span>发送时机</span>
            <label>
              <input
                type="radio"
                :name="`queue-timing-${run.id}`"
                :checked="!run.pendingBranch?.interject"
                :disabled="busy"
                @click.prevent="act(run.id, 'wait')"
              />
              本轮结束后
            </label>
            <label>
              <input
                type="radio"
                :name="`queue-timing-${run.id}`"
                :checked="!!run.pendingBranch?.interject"
                :disabled="busy"
                @click.prevent="act(run.id, 'interject')"
              />
              下个工具后插话
            </label>
          </div>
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
        <div class="queue-content">
          <span class="queue-preview" :title="preview">{{
            preview ||
            user.attachments?.[0]?.name ||
            user.virtualAttachments?.[0]?.title ||
            "附件消息"
          }}</span>
          <div
            v-if="user.attachments?.length || user.virtualAttachments?.length"
            class="queue-attachments"
          >
            <AttachmentCard
              v-for="asset in user.attachments"
              :key="asset.id"
              :asset="asset"
              :all-assets="user.attachments"
              :removable="false"
              :show-transcription="false"
              size="small"
            />
            <VirtualTextAttachments
              v-if="user.virtualAttachments?.length"
              :attachments="user.virtualAttachments"
              :editable="false"
              :commit="async () => {}"
            />
          </div>
        </div>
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
          @click="act(run.id, 'restore', user.id)"
        >
          撤回修改
        </button>
        <button
          v-if="!run.pendingBranch?.claimed || run.status !== 'queued'"
          :disabled="busy"
          @click="act(run.id, 'remove', user.id)"
        >
          删除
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
  color: var(--text-color);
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
.queue-content {
  flex: 1;
  min-width: 0;
}
.queue-heading {
  flex-wrap: wrap;
}
.queue-timing {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin-left: auto;
}
.queue-timing > span {
  color: var(--text-color-light);
}
.queue-timing label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}
.queue-timing input {
  margin: 0;
  accent-color: var(--primary-color);
}
.queue-timing label:has(input:checked) {
  color: var(--primary-color);
}
.queue-timing label:has(input:disabled) {
  opacity: 0.5;
  cursor: wait;
}
.queue-preview {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.queue-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px 0;
}
.queue-heading strong,
.queue-row small {
  color: var(--text-color-light);
}
.queue-row small,
.queue-row button {
  flex-shrink: 0;
}
button:disabled {
  opacity: 0.5;
  cursor: wait;
}
button:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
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
