<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { ChevronRight } from "lucide-vue-next";
import { diffWordsWithSpace } from "diff";
import type { PresetChange } from "../../services/presetDifferences";
const props = defineProps<{
  row: PresetChange;
  mode: "compare" | "group" | "selected";
}>();
const open = ref(false);
const parts = computed(() => {
  const { current, next } = props.row;
  if (!current || !next || current.text === next.text) return;
  return diffWordsWithSpace(current.text, next.text, { maxEditLength: 800 });
});
const status = computed(() => {
  const { current, next, changes, action } = props.row;
  if (props.mode === "selected") return action;
  if (props.row.enabledChange !== undefined) {
    const enabled = props.row.enabledChange;
    const state =
      props.mode === "group"
        ? enabled
          ? "将启用"
          : "将停用"
        : enabled
          ? "当前已停用"
          : "模板已停用";
    return changes
      .map((label) => (label === "启停状态" ? state : label))
      .join(" · ");
  }
  if (!current) return changes[0];
  if (!next) return props.mode === "group" ? "将移除" : "仅当前角色";
  return changes.join(" · ") || "相同";
});
</script>
<template>
  <article class="difference">
    <div class="line">
      <button type="button" :aria-expanded="open" @click="open = !open">
        <ChevronRight :size="16" :class="{ open }" />
        <strong>{{ row.next?.name || row.current?.name }}</strong>
        <span
          class="status"
          :class="{
            added: !row.current,
            removed:
              (!row.next || row.enabledChange !== undefined) &&
              mode === 'group',
            changed:
              row.current &&
              row.next &&
              row.changes.length &&
              !(mode === 'group' && row.enabledChange !== undefined),
          }"
          >{{ status }}</span
        >
        <span v-if="mode !== 'group' && row.hint" class="hint">{{
          row.hint
        }}</span>
      </button>
      <slot />
    </div>
    <div
      v-if="open"
      class="bodies"
      :class="{ single: !row.current || !row.next }"
    >
      <div
        v-for="(side, i) in [row.current, row.next]"
        :key="i"
        v-show="side"
        class="body"
      >
        <div class="label">
          {{ i ? "模板" : "当前"
          }}<template v-if="side">
            · {{ side.index >= 0 ? `${side.index + 1}. ` : "" }}{{ side.name
            }}<template v-if="side.caption">
              · {{ side.caption }}</template
            ></template
          >
        </div>
        <div v-if="parts" class="text">
          <template v-for="(part, k) in parts" :key="k"
            ><span
              v-if="i ? !part.removed : !part.added"
              :class="{ del: part.removed, ins: part.added }"
              >{{ part.value }}</span
            ></template
          >
        </div>
        <div v-else class="text">{{ side?.text || "（空）" }}</div>
      </div>
    </div>
  </article>
</template>
<style scoped>
.difference + .difference {
  border-top: 1px solid var(--border-color);
}
.line,
button {
  display: flex;
  align-items: center;
  gap: 10px;
}
.line {
  padding: 0 12px;
  min-height: 42px;
}
.line:hover {
  background: color-mix(in srgb, var(--primary-color) 5%, transparent);
}
button {
  cursor: pointer;
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: 11px 0;
  flex-wrap: wrap;
  overflow-wrap: anywhere;
}
button svg {
  flex: none;
  color: var(--text-color-secondary);
}
.open {
  transform: rotate(90deg);
}
.status,
.label,
.hint {
  color: var(--text-color-secondary);
  font-size: 13px;
}
.changed {
  color: var(--primary-color);
}
.added {
  color: var(--el-color-success);
}
.removed {
  color: var(--el-color-danger);
}
.bodies {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
  padding: 6px 16px 16px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.bodies.single {
  grid-template-columns: minmax(0, 1fr);
}
.label {
  margin-bottom: 6px;
  font-weight: 500;
}
.text {
  user-select: text;
  white-space: pre-wrap;
}
.del {
  background: color-mix(in srgb, var(--el-color-danger) 19%, transparent);
}
.ins {
  background: color-mix(in srgb, var(--el-color-success) 20%, transparent);
}
@media (max-width: 650px) {
  .bodies {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
