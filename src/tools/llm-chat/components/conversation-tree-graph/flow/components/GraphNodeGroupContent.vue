<script setup lang="ts">
import { computed } from "vue";
import {
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  Wrench,
} from "lucide-vue-next";
import GraphNodeContent from "./GraphNodeContent.vue";
import MessageGroupFooter from "../../../message/MessageGroupFooter.vue";
import type { GraphNodeData } from "../composables/graphNodeTypes";

const props = defineProps<{ data: GraphNodeData; compact?: boolean }>();
const emit = defineEmits<{
  selectMember: [id: string];
  toggleProcess: [id: string];
}>();
const group = computed(() => props.data.group!);
const members = computed(
  () => new Map(props.data.memberData!.map((m) => [m.message.id, m]))
);
const emptyCounts = new Map<string, number>();
</script>

<template>
  <div class="graph-group-content">
    <GraphNodeContent
      :data="data"
      :message="group.activityNode ?? members.get(group.actor.id)?.message"
      :compact="compact"
      header-only
    />
    <div v-for="slot in group.slots" :key="slot.id" class="group-slot">
      <button
        v-if="slot.kind === 'process'"
        type="button"
        class="process-toggle nodrag"
        :aria-expanded="slot.expanded"
        @click.stop="emit('toggleProcess', slot.id)"
        @dblclick.stop
      >
        <LoaderCircle v-if="slot.active" :size="12" class="process-running" />
        <Wrench v-else :size="12" class="process-icon" aria-hidden="true" />
        <span class="process-title">{{ slot.title }}</span>
        <span class="process-count">{{ slot.members.length }} 步</span>
        <span
          v-if="slot.failedToolCallCount"
          class="process-warning"
          title="包含失败、拒绝或取消的工具调用，展开查看"
          >{{ slot.failedToolCallCount }} 异常</span
        >
        <component
          :is="slot.expanded ? ChevronDown : ChevronRight"
          :size="13"
        />
      </button>
      <div
        v-if="slot.kind === 'message' || slot.expanded"
        :class="{ 'process-steps': slot.kind === 'process' }"
        class="nodrag nowheel"
      >
        <div
          v-for="member in slot.members"
          :key="member.id"
          class="group-segment nodrag"
          :class="{
            'is-segment-selected': member.id === data.selectedMemberId,
            'is-member-disabled': !members.get(member.id)!.data.isEnabled,
          }"
          :data-message-id="member.id"
          role="button"
          tabindex="0"
          :aria-label="
            '选择分段 ' +
            (group.members.findIndex((m) => m.id === member.id) + 1)
          "
          :aria-pressed="member.id === data.selectedMemberId"
          @click.stop="emit('selectMember', member.id)"
          @contextmenu="emit('selectMember', member.id)"
          @keydown.enter.self.prevent.stop="emit('selectMember', member.id)"
          @keydown.space.self.prevent.stop="emit('selectMember', member.id)"
        >
          <GraphNodeContent
            :data="members.get(member.id)!.data"
            :message="member"
            :compact="compact"
            hide-header
            :show-statistics="member.id === data.selectedMemberId"
          />
        </div>
      </div>
    </div>
    <div class="nodrag nowheel" @dblclick.stop>
      <MessageGroupFooter
        :group="group"
        :character-counts="emptyCounts"
        :tail-selected="data.selectedMemberId === group.tailId"
      />
    </div>
  </div>
</template>

<style scoped>
.graph-group-content {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.group-slot {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.process-toggle {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--container-bg);
  color: var(--text-color-light);
  font: inherit;
  font-size: 11px;
  line-height: 1.5;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}
.process-toggle:hover {
  border-color: var(--border-color);
  color: var(--text-color);
}
.process-icon {
  flex-shrink: 0;
  opacity: 0.75;
}
.process-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: start;
}
.process-count {
  flex-shrink: 0;
  color: var(--text-color-light);
  font-variant-numeric: tabular-nums;
}
.process-warning {
  flex-shrink: 0;
  color: var(--el-color-warning);
}
.process-steps {
  max-height: 220px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-inline: 2px;
}
.group-segment {
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 0.16s ease;
}
.group-segment + .group-segment {
  margin-top: 2px;
}
.group-segment:hover {
  background: color-mix(in srgb, var(--text-color) 5%, transparent);
}
.group-segment.is-segment-selected {
  background: color-mix(in srgb, var(--primary-color) 8%, transparent);
}
.group-segment:focus-visible {
  outline: 1px solid var(--primary-color);
  outline-offset: -1px;
}
.is-member-disabled {
  opacity: 0.65;
}
.graph-group-content :deep(.message-group-footer) {
  padding-top: 2px;
  font-size: 11px;
}
.graph-group-content :deep(.disclosure) {
  font-size: 11px;
}
.process-running {
  flex-shrink: 0;
  color: var(--primary-color);
  animation: graph-process-spin 1s linear infinite;
}
@keyframes graph-process-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .process-running {
    animation: none;
  }
}
</style>
