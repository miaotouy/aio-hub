<script setup lang="ts">
import { computed, ref, useId } from "vue";
import { ChevronDown, ChevronRight } from "lucide-vue-next";
import type { MessagePresentationGroup } from "../../utils/messagePresentation";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import MessageStatistics from "./MessageStatistics.vue";
import { getPresentationCharacterCount } from "../../composables/ui/useMessagePresentation";
import type { ChatMessageNode } from "@/shared/chat/types/message";
const props = defineProps<{
  group: MessagePresentationGroup;
  characterCounts: Map<string, number>;
  screenshotMode?: boolean;
  tailSelected?: boolean;
}>();
const emit = defineEmits<{ "layout-change": [] }>();
const { settings } = useChatSettings();
const expanded = ref(false);
const detailsId = useId();
const currentSegment = computed(() =>
  latest.value ? latest.value.index + 1 : props.group.members.length
);
const disclosureLabel = computed(
  () =>
    `${expanded.value ? "收起" : "展开"}统计：第 ${currentSegment.value} 段，共 ${props.group.members.length} 段`
);
const characterCount = (member: ChatMessageNode) =>
  getPresentationCharacterCount(props.characterCounts, member);
const textMembers = computed(() =>
  props.group.members.filter((m) => m.role !== "tool")
);
const chars = computed(() =>
  textMembers.value.reduce((sum, m) => sum + (characterCount(m) ?? 0), 0)
);
function hasRequestStats(member: ChatMessageNode) {
  if (member.role !== "assistant") return false;
  const m = member.metadata;
  return (
    (settings.value.uiPreferences.showTokenCount && !!m?.usage) ||
    ((props.screenshotMode ||
      settings.value.uiPreferences.showPerformanceMetrics) &&
      member.role === "assistant" &&
      (m?.tokensPerSecond !== undefined ||
        (m?.requestStartTime !== undefined &&
          (m?.firstTokenTime !== undefined ||
            m?.requestEndTime !== undefined))))
  );
}
const detailMembers = computed(() =>
  props.group.members
    .map((member, index) => ({ member, index }))
    .filter(({ member }) => {
      return (
        hasRequestStats(member) ||
        (settings.value.uiPreferences.showCharCount &&
          (characterCount(member) ?? 0) > 0) ||
        (settings.value.uiPreferences.showTokenCount &&
          member.metadata?.contentTokens !== undefined)
      );
    })
);
const latest = computed(() => {
  const entries = detailMembers.value;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (hasRequestStats(entries[i].member)) return entries[i];
  }
  return [...entries].reverse().find(({ member }) => member.role !== "tool");
});
const latestUsage = computed(() =>
  [...props.group.members]
    .reverse()
    .find((member) => member.role === "assistant" && !!member.metadata?.usage)
);
</script>
<template>
  <div class="message-group-footer chat-message-group-footer">
    <div class="summary">
      <button
        type="button"
        class="disclosure"
        :aria-expanded="expanded"
        :aria-controls="detailsId"
        :aria-label="disclosureLabel"
        :title="disclosureLabel"
        @click="
          expanded = !expanded;
          emit('layout-change');
        "
      >
        <span aria-hidden="true"
          >{{ currentSegment }}/{{ group.members.length }}</span
        >
        <component
          :is="expanded ? ChevronDown : ChevronRight"
          :size="13"
          aria-hidden="true"
        />
      </button>
      <MessageStatistics
        v-if="
          !expanded &&
          latest &&
          !(
            !screenshotMode &&
            tailSelected &&
            latest.index === group.members.length - 1
          )
        "
        :message="latest.member"
        :usage-message="latest.member.metadata?.usage ? undefined : latestUsage"
        :char-count="characterCount(latest.member)"
        :screenshot-mode="screenshotMode"
      />
    </div>
    <div v-if="expanded" :id="detailsId" class="details">
      <div class="summary">
        <span>共 {{ group.members.length }} 段</span>
        <span
          v-if="settings.uiPreferences.showCharCount && chars"
          data-meta-type="char"
          >合计 {{ chars.toLocaleString() }} 字</span
        >
      </div>
      <div
        v-for="{ member, index } in detailMembers"
        :key="member.id"
        class="detail-row"
      >
        <span class="member-label"
          >{{ index + 1 }} ·
          {{
            member.role === "tool"
              ? "工具"
              : member.role === "user"
                ? "提问"
                : "回复"
          }}</span
        >
        <MessageStatistics
          :message="member"
          :char-count="characterCount(member)"
          :screenshot-mode="screenshotMode"
        />
      </div>
    </div>
  </div>
</template>
<style scoped>
.message-group-footer {
  padding-top: 6px;
  color: var(--text-color-light);
  font-size: 12px;
}
.summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
}
.disclosure {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: transparent;
  border: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
  padding: 2px 0;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
}
.disclosure:hover,
.disclosure:focus-visible {
  color: var(--primary-color);
}
.disclosure:focus-visible {
  outline: 1px solid var(--primary-color);
  outline-offset: 2px;
}
.details {
  display: grid;
  gap: 8px;
  padding-block: 8px;
}
.detail-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
}
.member-label {
  flex: 0 0 auto;
  opacity: 0.7;
}
</style>
