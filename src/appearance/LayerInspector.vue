<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import { RotateCcw } from "lucide-vue-next";
import {
  conditions,
  slots,
  type Condition,
  type Placement,
} from "@/shared/chat/appearance";
import {
  resolveLayer,
  editablePlacement,
  type LayerIR,
  type ViewContext,
} from "./compile";
const props = defineProps<{
  item: LayerIR;
  variant: Condition | "";
  inherited: boolean;
  view: ViewContext;
  images: { value: string; label: string }[];
}>();
const emit = defineEmits<{
  patch: [patch: Partial<Placement>];
  reset: [key?: keyof Placement];
  rename: [name: string];
  assets: [];
}>();
const value = computed(() => editablePlacement(props.item, props.variant));
const editing = computed(() => {
  const target = props.inherited ? props.item.patch : props.item.layer;
  return props.variant ? target?.variants?.[props.variant] : target;
});
const effective = computed(() => {
  const trace: Partial<Record<keyof Placement, string>> = {};
  const resolved = resolveLayer(props.item, props.view, trace);
  const label =
    conditions[trace.opacity as Condition] ?? trace.opacity ?? "默认";
  return { label, opacity: resolved.opacity };
});
const parameters = [
  ["scale", "缩放", 5, 400, "%"],
  ["opacity", "不透明度", 0, 100, "%"],
  ["rotation", "旋转", -180, 180, "°"],
  ["fade", "下缘渐隐", 0, 100, "%"],
  ["extent", "占位高度", 10, 90, "%"],
] as const;
const lengths = [
  ["width", "宽度"],
  ["height", "高度"],
  ["insetX", "水平定位"],
  ["insetY", "垂直定位"],
] as const;
function lengthChanged(e: Event, k: (typeof lengths)[number][0]) {
  const el = e.target as HTMLInputElement;
  const text = el.value.trim();
  if (
    !text ||
    !CSS.supports(k === "width" || k === "height" ? k : "left", text)
  ) {
    el.value = value.value[k];
    return;
  }
  emit("patch", { [k]: text });
}
</script>
<template>
  <div class="inspector">
    <label v-if="!inherited && !variant"
      >名称<input
        :value="item.layer.name"
        @change="
          emit(
            'rename',
            ($event.target as HTMLInputElement).value.trim() || item.layer.name
          )
        "
    /></label>
    <label v-if="!variant"
      >位置<select
        :value="value.slot"
        @change="
          emit('patch', {
            slot: ($event.target as HTMLSelectElement)
              .value as Placement['slot'],
          })
        "
      >
        <option v-for="(label, key) in slots" :key="key" :value="key">
          {{ label }}
        </option>
      </select></label
    >
    <label
      >图片<select
        :value="value.source"
        @change="
          emit('patch', { source: ($event.target as HTMLSelectElement).value })
        "
      >
        <option value="">
          {{ value.slot === "shell.rail.bottom" ? "无图片" : "仅用 CSS" }}
        </option>
        <option
          v-if="value.source && !images.some((i) => i.value === value.source)"
          :value="value.source"
        >
          图片已移除，请重新选择
        </option>
        <option v-for="image of images" :key="image.value" :value="image.value">
          {{ image.label }}
        </option></select
      ><button type="button" @click.prevent="emit('assets')">
        素材
      </button></label
    >
    <label v-if="variant"
      >显示<input
        type="checkbox"
        :checked="value.visible"
        @change="emit('patch', { visible: !value.visible })"
    /></label>
    <div class="anchor-line">
      <div class="anchor" aria-label="对齐锚点">
        <template v-for="y in ['top', 'center', 'bottom'] as const" :key="y"
          ><button
            v-for="x in ['left', 'center', 'right'] as const"
            :key="x"
            :aria-label="`${{ left: '左', center: '中', right: '右' }[x]}${{ top: '上', center: '中', bottom: '下' }[y]}`"
            type="button"
            :class="{ active: value.align === x && value.vertical === y }"
            @click="emit('patch', { align: x, vertical: y })"
          >
            <i /></button
        ></template>
      </div>
      <div>
        <label
          >适配<select
            :value="value.fit"
            @change="
              emit('patch', {
                fit: ($event.target as HTMLSelectElement)
                  .value as Placement['fit'],
              })
            "
          >
            <option value="contain">完整显示</option>
            <option value="cover">铺满裁切</option>
            <option value="fill">拉伸</option>
          </select></label
        >
        <label
          >水平镜像<input
            type="checkbox"
            :checked="value.flip"
            @change="emit('patch', { flip: !value.flip })"
        /></label>
      </div>
    </div>
    <div class="pairs">
      <label v-for="k in ['dx', 'dy'] as const" :key="k"
        >{{ k === "dx" ? "微调 X" : "微调 Y"
        }}<input
          type="number"
          :value="value[k]"
          @change="
            emit('patch', {
              [k]: Number(($event.target as HTMLInputElement).value),
            })
          "
      /></label>
    </div>
    <template v-for="[key, label, min, max, unit] of parameters" :key="key"
      ><label
        v-if="
          key !== 'extent' ||
          value.slot.startsWith('pane.start.') ||
          value.slot === 'shell.rail.bottom'
        "
        class="slider"
        ><span>{{ label }}</span
        ><input
          type="range"
          :min="min"
          :max="max"
          :value="value[key]"
          @input="
            emit('patch', {
              [key]: Number(($event.target as HTMLInputElement).value),
            })
          " /><output>{{ value[key] }}{{ unit }}</output
        ><button
          type="button"
          :title="`恢复${label}`"
          :disabled="editing?.[key] === undefined"
          @click.prevent="emit('reset', key)"
        >
          <RotateCcw /></button></label
    ></template>
    <small v-if="effective.opacity !== value.opacity"
      >当前不透明度 {{ effective.opacity }}% · {{ effective.label }}</small
    >
    <details>
      <summary>尺寸与定位</summary>
      <div class="lengths">
        <label v-for="[key, name] of lengths" :key="key"
          >{{ name
          }}<input :value="value[key]" @change="lengthChanged($event, key)"
        /></label>
      </div>
    </details>
    <button type="button" class="restore" @click="emit('reset')">
      <RotateCcw />{{
        variant ? "清除本状态调整" : inherited ? "恢复图层继承" : "清除位置微调"
      }}
    </button>
  </div>
</template>
<style scoped>
.inspector,
.lengths,
.anchor-line > div {
  display: grid;
  gap: 9px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
label,
.anchor-line {
  display: flex;
  align-items: center;
  gap: 9px;
  white-space: nowrap;
  min-width: 0;
}
label input:not([type="checkbox"]),
label select,
.anchor-line > div:last-child {
  flex: 1;
  min-width: 0;
  width: 0;
}
.slider span {
  width: 56px;
}
.slider output {
  width: 40px;
  font-size: 12px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.pairs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.anchor-line {
  gap: 18px;
}
.anchor-line .anchor {
  display: grid;
  grid-template-columns: repeat(3, 22px);
  gap: 1px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 3px;
}
.anchor button {
  width: 22px;
  height: 22px;
}
.anchor i {
  display: block;
  width: 5px;
  height: 5px;
  background: currentColor;
  border-radius: 50%;
}
summary {
  cursor: pointer;
  color: var(--text-color-light);
}
.lengths {
  padding: 10px 0 0;
}
.restore {
  justify-self: start;
  color: var(--primary-color);
}
</style>
