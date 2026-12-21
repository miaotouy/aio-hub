<script setup lang="ts">
import { computed, onBeforeUpdate, onUpdated, ref } from "vue";
import { BookOpen, ChevronRight, Sparkles } from "lucide-vue-next";
import NativeRecordMarkdown from "@/tools/rich-text-renderer/components/nodes/NativeRecordMarkdown.vue";
import { useRecordReading } from "../../composables/ui/useMessageReadingState";
import type { MessageResources } from "@/tools/rich-text-renderer/utils/messageResources";
import {
  nativeRecordKind,
  projectRecordFields,
  readRecordArguments,
} from "../../utils/nativeRecordDisplay";
import NativeRecordInk from "./NativeRecordInk.vue";

const props = defineProps<{
  nodeId: string;
  toolId: string;
  methodName: string;
  raw: string;
  pathBased?: boolean;
  fields?: Record<string, unknown>;
  activeField?: string;
  streaming: boolean;
  status: string;
  tone?: "success" | "warning";
  defaultCollapsed?: boolean;
  screenshotMode?: boolean;
  errorSummary?: string;
  pending?: boolean;
  resources?: MessageResources;
  resolveAsset?: (source: string) => string;
}>();

const kind = computed(() => nativeRecordKind(props.toolId, props.methodName));
const preview = computed(() =>
  readRecordArguments(
    props.raw,
    props.pathBased,
    props.fields,
    props.activeField
  )
);
const record = computed(
  () =>
    kind.value &&
    projectRecordFields(kind.value, props.methodName, preview.value)
);
const partialKey = computed(() =>
  kind.value === "diary"
    ? preview.value.partialField?.toLowerCase()
    : preview.value.partialField
);
const writing = (field?: string) =>
  !!field && props.streaming && partialKey.value === field;
const rawFallback = computed(() => {
  if (!record.value || record.value.body.length) return false;
  if (props.pathBased && !Object.keys(preview.value.fields).length)
    return !!props.raw;
  if (props.streaming && !preview.value.complete) return false;
  // An update can legitimately carry just a rename or new tags/priority.
  if (
    props.methodName === "updateEntryContent" &&
    record.value.meta.some((field) => field.key.startsWith("replace"))
  )
    return false;
  return !!props.raw;
});

const { choice, choose, positions } = useRecordReading();
const collapsed = computed(
  () => !(choice(props.nodeId) ?? !props.defaultCollapsed)
);
const paper = ref<HTMLElement>();
function onScroll() {
  const el = paper.value;
  if (!el?.clientHeight || props.screenshotMode) return;
  if (el.scrollHeight - el.clientHeight - el.scrollTop > 12) {
    // At the first line scrollTop is zero; the reader still owns this card.
    positions.set(props.nodeId, el.scrollTop);
    choose(props.nodeId, true);
  } else if (props.streaming) positions.delete(props.nodeId);
  else positions.set(props.nodeId, el.scrollTop);
}
function restoreScroll() {
  const el = paper.value;
  if (el)
    el.scrollTop =
      positions.get(props.nodeId) ?? (props.streaming ? el.scrollHeight : 0);
}
function toggle() {
  if (!props.screenshotMode) choose(props.nodeId, collapsed.value);
}
let followAfterUpdate = false;
onBeforeUpdate(() => {
  const el = paper.value;
  followAfterUpdate =
    !!el &&
    !collapsed.value &&
    el.clientHeight > 0 &&
    el.scrollHeight - el.clientHeight - el.scrollTop <= 12;
});
onUpdated(() => {
  const el = paper.value;
  if (el && followAfterUpdate) el.scrollTop = el.scrollHeight;
});
</script>

<template>
  <section v-if="record" class="record-card" :class="kind">
    <button
      type="button"
      class="inline-summary record-header"
      :aria-expanded="!collapsed"
      :disabled="screenshotMode"
      @click="toggle"
    >
      <ChevronRight class="summary-chevron" :size="15" aria-hidden="true" />
      <component
        :is="kind === 'diary' ? BookOpen : Sparkles"
        :size="16"
        aria-hidden="true"
      />
      <strong class="record-title" :title="record.title?.text"
        ><NativeRecordInk
          :text="record.title?.text || (kind === 'diary' ? '写日记' : '写思绪')"
          :writing="writing(record.title?.key)"
      /></strong>
      <time v-if="record.date"
        ><NativeRecordInk
          :text="record.date.text"
          :writing="writing(record.date.key)"
      /></time>
      <span class="record-status" :class="tone" role="status">{{
        streaming && preview.complete ? "待回执" : status
      }}</span>
    </button>
    <div v-if="errorSummary" class="record-error">{{ errorSummary }}</div>
    <div
      v-if="!collapsed"
      ref="paper"
      class="record-paper"
      :class="{ capture: screenshotMode }"
      @vue:mounted="restoreScroll"
      tabindex="0"
      @scroll.passive="onScroll"
    >
      <dl
        v-if="record.meta.length || record.date"
        class="record-meta"
        :class="{ 'date-only': !record.meta.length }"
      >
        <div v-if="record.date" class="compact-date">
          <dt>日期</dt>
          <dd>
            <time
              ><NativeRecordInk
                :text="record.date.text"
                :writing="writing(record.date.key)"
            /></time>
          </dd>
        </div>
        <div v-for="field in record.meta" :key="field.key">
          <dt>{{ field.label }}</dt>
          <dd>
            <NativeRecordInk :text="field.text" :writing="writing(field.key)" />
          </dd>
        </div>
      </dl>
      <div
        class="record-fields"
        :class="{ comparison: record.body.length > 1 }"
      >
        <section
          v-for="field in record.body"
          :key="field.key"
          class="record-field"
        >
          <div v-if="field.label" class="field-label">{{ field.label }}</div>
          <NativeRecordMarkdown
            v-if="preview.complete && field.text"
            :text="field.text"
            :resources="resources"
            :resolve-asset="resolveAsset"
          />
          <NativeRecordInk
            v-else-if="field.text || writing(field.key)"
            :text="field.text"
            :writing="writing(field.key)"
          />
          <span v-else-if="partialKey !== field.key" class="empty">{{
            field.empty || "正文为空"
          }}</span>
        </section>
      </div>
      <pre v-if="rawFallback" class="raw">{{ raw }}</pre>
    </div>
  </section>
</template>

<style
  scoped
  src="../../../rich-text-renderer/components/nodes/inlineDisclosure.css"
></style>
<style scoped>
.record-card {
  --record-accent: var(--primary-color);
  min-width: 0;
  container-type: inline-size;
  margin-block: 8px;
  color: var(--text-color);
  background: var(--card-bg);
  border: var(--border-width) solid
    color-mix(in srgb, var(--record-accent) 28%, var(--border-color));
  border-radius: 8px;
  overflow: hidden;
  backdrop-filter: blur(var(--ui-blur));
}
.diary {
  --record-accent: var(--warning-color);
}
.record-header {
  flex-wrap: nowrap;
  box-sizing: border-box;
  width: 100%;
  padding: 7px 12px;
  color: var(--record-accent);
  background: color-mix(in srgb, var(--record-accent) 7%, transparent);
}
.record-header:hover {
  background: color-mix(in srgb, var(--record-accent) 12%, transparent);
}
.record-title {
  flex: 1 1 0%;
  min-width: 0;
  color: var(--text-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.record-title :deep(.ink) {
  white-space: nowrap;
}
.record-header time {
  max-width: 14ch;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.record-status {
  flex: none;
  margin-inline-start: auto;
  white-space: nowrap;
}
.record-header time,
.record-status,
.record-meta,
.field-label,
.empty {
  color: var(--text-color-light);
  font-size: 0.85em;
}
.record-status.success {
  color: color-mix(in srgb, var(--success-color) 55%, var(--text-color));
}
.record-status.warning {
  color: color-mix(in srgb, var(--warning-color) 60%, var(--text-color));
}
.record-error {
  padding: 6px 12px;
  color: var(--warning-color);
  overflow-wrap: anywhere;
  font-size: 0.9em;
}
.record-paper.capture {
  max-height: none;
}
.record-paper {
  box-sizing: border-box;
  max-height: min(34vh, 16rem);
  overflow: auto;
  overflow-anchor: none;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  border-block-start: var(--border-width) solid var(--border-color);
  padding: 10px 14px;
  overflow-wrap: anywhere;
}
.record-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 16px;
  margin: 0;
}
.record-meta > div {
  display: flex;
  align-items: baseline;
  max-width: 100%;
  min-width: 0;
  gap: 5px;
}
.record-meta dd {
  margin: 0;
  min-width: 0;
  padding-inline-end: 16px;
  color: var(--text-color);
}
.record-meta dt {
  flex: none;
}
.record-meta.date-only,
.record-meta > .compact-date {
  display: none;
}
@container (max-width: 24rem) {
  .record-header time {
    display: none;
  }
  .record-meta.date-only,
  .record-meta > .compact-date {
    display: flex;
  }
}
.record-meta + .record-fields:not(:empty) {
  margin-top: 8px;
}
.comparison {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17em), 1fr));
  gap: 8px;
}
.record-field {
  min-width: 0;
  padding-inline-end: 21px;
  line-height: 1.7;
}
.comparison .record-field {
  border-inline-start: 2px solid
    color-mix(in srgb, var(--record-accent) 36%, transparent);
  padding-inline-start: 9px;
}
.field-label {
  margin-bottom: 4px;
}
.raw {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
