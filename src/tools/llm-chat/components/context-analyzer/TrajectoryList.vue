<template>
  <section class="trajectory" aria-label="当前分支的上下文轨迹">
    <header>
      <strong>当前分支</strong
      ><span>{{ groups.length }} 轮 · {{ entries.length }} 次发送</span>
    </header>
    <div class="rounds" ref="rounds">
      <details
        v-for="(group, index) in groups"
        :key="group.key"
        :open="group.rows.some((r) => r.attemptId === selectedId)"
      >
        <summary>
          <span class="ordinal">{{ index + 1 }}</span
          ><strong>{{ group.title }}</strong
          ><span class="note">{{
            group.rows[group.rows.length - 1]?.summary
          }}</span>
        </summary>
        <button
          v-for="r in group.rows"
          :key="r.attemptId"
          type="button"
          :aria-pressed="r.attemptId === selectedId"
          @click="$emit('select', r.attemptId)"
        >
          <span>尝试 {{ r.attemptIndex }}</span
          ><strong>{{ r.model }}</strong
          ><span>{{ labels[r.status] }}</span
          ><span class="note">{{ r.summary }}</span>
        </button>
      </details>
    </div>
  </section>
</template>
<script setup lang="ts">
import { computed, ref, watchPostEffect } from "vue";
import type { ContextTrajectoryEntry } from "@/shared/chat/types/requestSnapshot";
import type { ChatSessionDetail } from "@/shared/chat/session";
import { getMessageText } from "@/shared/chat/content";
const props = defineProps<{
  entries: ContextTrajectoryEntry[];
  nodes: ChatSessionDetail["nodes"];
  selectedId: string;
}>();
defineEmits<{ select: [id: string] }>();
const labels = { completed: "完成", error: "失败", aborted: "已取消" };
const groups = computed(() => {
  const groups = new Map<
    string,
    { key: string; title: string; rows: ContextTrajectoryEntry[] }
  >();
  for (const row of props.entries) {
    const key = row.triggerNodeId ?? row.requestId;
    if (!groups.has(key)) {
      const node = row.triggerNodeId && props.nodes[row.triggerNodeId];
      const title = node && getMessageText(node).trim().slice(0, 72);
      groups.set(key, { key, title: title || "模型请求", rows: [] });
    }
    groups.get(key)!.rows.push(row);
  }
  return [...groups.values()];
});
const rounds = ref<HTMLElement>();
watchPostEffect(() => {
  if (!props.selectedId || !props.entries.length) return;
  const box = rounds.value,
    row = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
  if (box && row) {
    const offset =
      row.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (offset < 0 || offset + row.offsetHeight > box.clientHeight)
      box.scrollTop += offset;
  }
});
</script>
<style scoped>
.trajectory {
  border-bottom: var(--border-width) solid var(--border-color);
  padding-bottom: 12px;
}
.trajectory header,
.trajectory summary,
.trajectory button {
  display: flex;
  align-items: center;
  gap: 10px;
}
.trajectory header {
  justify-content: space-between;
  margin-bottom: 8px;
}
.trajectory header span,
.ordinal,
.note {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.rounds {
  max-height: 220px;
  overflow: auto;
}
.trajectory summary {
  cursor: pointer;
  padding: 6px;
  border-radius: 6px;
}
.trajectory summary::before {
  content: "▸";
  color: var(--el-text-color-secondary);
}
.trajectory details[open] > summary::before {
  content: "▾";
}
.trajectory strong,
.note {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trajectory summary strong {
  max-width: 56%;
}
.trajectory button {
  width: 100%;
  padding: 6px 12px 6px 32px;
  background: transparent;
  border: 0;
  border-radius: 6px;
  color: inherit;
  font: inherit;
  cursor: pointer;
  text-align: left;
}
.trajectory button:hover,
.trajectory summary:hover {
  background: var(--input-bg);
}
.trajectory button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  box-shadow: inset 0 0 0 1px var(--el-color-primary);
  color: var(--el-color-primary);
}
.trajectory button > span:not(.note) {
  white-space: nowrap;
}
</style>
