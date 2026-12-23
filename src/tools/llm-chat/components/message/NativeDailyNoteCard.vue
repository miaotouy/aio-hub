<script setup lang="ts">
import { computed, onBeforeUpdate, onUpdated, ref } from "vue";
import { useResizeObserver } from "@vueuse/core";
import {
  BookOpen,
  Check,
  ChevronRight,
  Folder,
  NotebookPen,
  PenLine,
  Sparkles,
  Tags,
} from "lucide-vue-next";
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
const icon = computed(() => {
  if (kind.value === "recall") return Sparkles;
  return props.methodName === "update" ? NotebookPen : BookOpen;
});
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
// 共用原生滚动条。两栏等距移动，短栏读到末尾时由 sticky 留在视口内。
const columns = ref<HTMLElement[]>([]);
useResizeObserver(
  () =>
    columns.value.length > 1 && !props.screenshotMode ? columns.value : [],
  (entries) => {
    for (const { target, contentRect } of entries) {
      (target as HTMLElement).style.setProperty(
        "--field-height",
        `${contentRect.height}px`
      );
    }
  }
);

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
      <component :is="icon" class="record-icon" :size="17" aria-hidden="true" />
      <strong
        class="record-title"
        :title="record.fileName || record.title?.text"
        ><NativeRecordInk
          :text="record.title?.text || (kind === 'diary' ? '写日记' : '写思绪')"
          :writing="writing(record.title?.key)"
      /></strong>
      <time v-if="record.date"
        ><NativeRecordInk
          :text="record.date.text"
          :writing="writing(record.date.key)"
      /></time>
      <span class="record-status" :class="tone" role="status">
        <Check v-if="tone === 'success'" :size="14" aria-hidden="true" />
        {{ streaming && preview.complete ? "待回执" : status }}
      </span>
      <ChevronRight class="summary-chevron" :size="15" aria-hidden="true" />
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
          <dt
            v-if="kind === 'diary'"
            :title="field.label"
            :aria-label="field.label"
          >
            <component
              :is="field.key === 'folder' ? Folder : PenLine"
              :size="14"
              aria-hidden="true"
            />
          </dt>
          <dt v-else>{{ field.label }}</dt>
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
          <div ref="columns" class="field-content">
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
          </div>
        </section>
      </div>
      <pre v-if="rawFallback" class="raw">{{ raw }}</pre>
      <div v-if="record.tag" class="record-tags">
        <Tags :size="14" :aria-label="record.tag.label" />
        <NativeRecordInk
          :text="record.tag.text"
          :writing="writing(record.tag.key)"
        />
      </div>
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
  --record-rule: color-mix(
    in srgb,
    var(--record-accent) 14%,
    var(--border-color)
  );
  --record-gutter: 15px;
  min-width: 0;
  container-type: inline-size;
  margin-block: 8px;
  color: var(--text-color);
  background: var(--card-bg);
  border: var(--border-width) solid var(--record-rule);
  border-radius: 10px;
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
  padding: 9px var(--record-gutter);
  gap: 9px;
  border-radius: 0;
  background: color-mix(in srgb, var(--record-accent) 5%, transparent);
}
.record-icon {
  color: var(--record-accent);
}
.record-header:hover {
  background: color-mix(in srgb, var(--record-accent) 10%, transparent);
}
.record-title {
  flex: 1 1 0%;
  font-weight: 600;
  font-size: 1.05em;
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
  font-variant-numeric: tabular-nums;
  max-width: 14ch;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.record-status {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
}
.record-header time,
.record-status,
.record-meta,
.record-tags,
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
  max-height: min(38vh, 20rem);
  overflow: auto;
  overflow-anchor: none;
  overscroll-behavior-y: auto;
  scrollbar-width: thin;
  border-block-start: var(--border-width) solid var(--record-rule);
  padding: 11px var(--record-gutter);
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
  align-items: center;
  max-width: 100%;
  min-width: 0;
  gap: 5px;
}
.record-meta dd {
  margin: 0;
  min-width: 0;
  color: color-mix(in srgb, var(--text-color) 55%, var(--text-color-light));
}
.record-meta dt,
.record-tags svg {
  display: flex;
  flex: none;
}
.record-tags {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding-top: 9px;
  margin-top: 10px;
  border-top: var(--border-width) dashed var(--record-rule);
}
.record-tags svg {
  margin-top: 0.25em;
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
  gap: 16px 28px;
}
@container (min-width: 37em) {
  .comparison {
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
  }
  .record-paper:not(.capture) .comparison .field-content {
    position: sticky;
    /* 100% 是滚动视口高度；超出一屏时，等末行进入视口再停。 */
    top: min(0px, calc(100% - var(--field-height)));
  }
  .comparison .record-field + .record-field {
    border-inline-start: var(--border-width) solid var(--record-rule);
    margin-inline-start: -14px;
    padding-inline-start: 14px;
  }
}
.record-field {
  min-width: 0;
  font-size: 0.95em;
  line-height: 1.75;
}
.field-content:has(.nib),
.record-tags:has(.nib),
.record-meta dd:has(.nib) {
  padding-inline-end: 20px;
}
.field-label {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  font-weight: 500;
}
.field-label::before {
  content: "";
  height: 1em;
  width: 3px;
  border-radius: 2px;
  background: currentColor;
}
.record-field + .record-field .field-label {
  color: color-mix(in srgb, var(--record-accent) 70%, var(--text-color));
}
.raw {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
