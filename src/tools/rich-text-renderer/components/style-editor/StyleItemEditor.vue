<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts">
import { computed, ref } from "vue";
import { splitDual, type PreviewInfo } from "./previewStyle";
import { RotateCcw, Copy, ChevronDown, Sun, Moon } from "lucide-vue-next";
import { useClipboard } from "@vueuse/core";
import { customMessage } from "@/utils/customMessage";
import type { MarkdownStyleOption } from "@/shared/rich-text/types";
import {
  elements,
  fields,
  variableName,
  type StyleField,
  type MarkdownElement,
} from "../../utils/styleUtils";

const props = defineProps<{
  element: MarkdownElement;
  value?: MarkdownStyleOption;
  parent?: MarkdownStyleOption;
  info: PreviewInfo;
  personal: boolean;
}>();
const emit = defineEmits<{ change: [item?: MarkdownStyleOption] }>();
const inspecting = ref(false);
const definition = computed(() => elements[props.element]);
const legacy = computed(
  () => props.personal && !!props.value && !props.value.inherit
);
const ordered = computed(() => definition.value.fields);
const advanced = (k: StyleField) => k === "textShadow" || k === "boxShadow";
const choices: Partial<Record<StyleField, string[][]>> = {
  fontStyle: [
    ["normal", "正体"],
    ["italic", "斜体"],
  ],
  fontWeight: [
    ["300", "细体 300"],
    ["400", "常规 400"],
    ["500", "中等 500"],
    ["600", "半粗 600"],
    ["700", "粗体 700"],
    ["800", "特粗 800"],
  ],
  textDecoration: [
    ["none", "无"],
    ["underline", "下划线"],
    ["line-through", "删除线"],
    ["overline", "上划线"],
  ],
};
choices.markerWeight = choices.fontWeight;
function label(key: StyleField) {
  if (props.element === "blockquote" && key === "borderColor") return "左边线";
  if (props.element === "quote" && key === "color") return "对白颜色";
  return fields[key][0];
}
function dual(key: StyleField) {
  return splitDual(String(props.value?.[key] ?? ""));
}
function setPair(key: StyleField, index?: number, value?: string | null) {
  const current = String(
    props.value?.[key] || props.info.actual[key] || "var(--primary-color)"
  );
  const pair = dual(key) ?? [current, current];
  if (index !== undefined) {
    if (!value) return;
    pair[index] = value;
  }
  set(key, "light-dark(" + pair.join(", ") + ")");
}
const presets: Partial<Record<StyleField, string[]>> = {
  borderRadius: ["0", "4px", "8px", "12px", "0 8px 8px 0"],
  fontSize: ["1em", "1.25em", "1.5em", "2em"],
  fontFamily: ["serif", "sans-serif", "monospace"],
  marginBlock: ["0", "4px", "8px", "12px", "16px 8px"],
  paddingInlineStart: ["1em", "1.5em", "2em", "3em"],
};
const colorChoices = [
  ["主色", "var(--primary-color)"],
  ["正文色", "var(--text-color)"],
  ["次要文字", "var(--text-color-light)"],
  ["浅色底", "color-mix(in srgb, var(--primary-color) 12%, transparent)"],
  ["透明", "transparent"],
];
function isColor(k: StyleField) {
  return k.toLowerCase().includes("color") || k === "headerBackground";
}
function change(patch: MarkdownStyleOption) {
  const next = {
    enabled: true,
    ...(props.personal && !props.value ? { inherit: true } : {}),
    ...props.value,
    ...patch,
  };
  for (const key of Object.keys(fields) as StyleField[])
    if (!next[key]) delete next[key];
  emit(
    "change",
    next.enabled === false ||
      Object.keys(next).some((k) => k !== "inherit" && k !== "enabled")
      ? next
      : undefined
  );
}
function set(k: StyleField, v?: string | null) {
  change({ [k]: v ?? undefined });
}
// 分项调节只处理可无损拆开的长度，复杂表达式保留在 CSS 输入框中。
const corners = computed(() => {
  const raw = props.value?.borderRadius?.trim() || "0";
  const parts = raw.split(/\s+/);
  if (
    parts.length > 4 ||
    parts.some((v) => !/^(?:0|[\d.]+(?:px|em|rem|%))$/.test(v))
  )
    return;
  const [a, b = a, c = a, d = b] = parts;
  return [a, b, c, d];
});
function setCorner(index: number, value: string) {
  if (!corners.value) return;
  const next = [...corners.value];
  next[index] = /^\d+(?:\.\d+)?$/.test(value) ? value + "px" : value || "0";
  set("borderRadius", next.join(" "));
}
function shadowParts(key: StyleField) {
  const value = String(props.value?.[key] || "0 0 0 var(--primary-color)");
  const match =
    /^(inset )?(-?[\d.]+(?:px)?)\s+(-?[\d.]+(?:px)?)\s+([\d.]+(?:px)?)(?:\s+(-?[\d.]+(?:px)?))?(?:\s+(.+))?$/.exec(
      value.trim()
    );
  if (!match || (match[6] && !CSS.supports("color", match[6]))) return;
  return {
    inset: !!match[1],
    lengths: match
      .slice(2, key === "textShadow" ? 5 : 6)
      .map((v) => parseFloat(v || "0")),
    color: match[6] || "currentColor",
  };
}
function adjustShadow(key: StyleField, index: number, value: string) {
  const parts = shadowParts(key);
  if (!parts) return;
  if (index === -1) parts.inset = !parts.inset;
  else if (index === -2) parts.color = value;
  else parts.lengths[index] = Number(value) || 0;
  set(
    key,
    (parts.inset ? "inset " : "") +
      parts.lengths.map((v) => v + "px").join(" ") +
      " " +
      parts.color
  );
}
function placeholder(k: StyleField) {
  const inherited =
    !legacy.value && props.parent?.enabled !== false && props.parent?.[k];
  return inherited ? "继承 · " + inherited : "跟随主题";
}
const { copy } = useClipboard();
async function copyVariable(k: StyleField) {
  const name = variableName(props.element, k);
  try {
    await copy(name);
    customMessage.success("已复制 " + name);
  } catch {
    customMessage.error("复制变量失败，请检查剪贴板权限");
  }
}
</script>
<template>
  <div class="inspector">
    <div class="item-heading">
      <strong>{{ definition.label }}</strong>
      <button
        type="button"
        :disabled="!value"
        title="恢复此元素的全部属性"
        @click="emit('change')"
      >
        恢复继承
      </button>
      <el-switch
        size="small"
        :model-value="value?.enabled !== false"
        :aria-label="'启用' + definition.label + '样式'"
        @change="change({ enabled: !!$event })"
      />
    </div>
    <div class="inspect-bar">
      <button
        type="button"
        :aria-pressed="inspecting"
        @click="inspecting = !inspecting"
      >
        {{ inspecting ? "返回编辑" : "查看来源" }}
      </button>
      <span
        v-if="info.contrast != null"
        :class="{ low: info.low }"
        title="按预览文字和底色估算，普通文字建议至少 4.5∶1，大字至少 3∶1"
        >{{ element === "quote" ? "对白" : ""
        }}{{ info.low ? "对比度偏低" : "对比度" }}
        {{ info.contrast.toFixed(2) }}∶1</span
      >
    </div>
    <div
      v-if="info.markerContrast != null"
      class="behavior"
      :class="{ low: info.markerLow }"
    >
      引号对比度{{ info.markerLow ? "偏低" : "" }}
      {{ info.markerContrast.toFixed(2) }}∶1
    </div>
    <div v-if="info.behavior" class="behavior">{{ info.behavior }}</div>
    <div v-if="inspecting" class="sources">
      <div v-for="key in ordered" :key="key">
        <b>{{ label(key) }}</b>
        <span>{{ info.sources[key] || "主题或默认样式" }}</span>
        <span
          >预览 ·
          {{
            info.actual[key] ||
            (key === "hoverColor" ? "悬停链接查看" : "无对应元素")
          }}</span
        >
      </div>
    </div>
    <template v-else>
      <label v-if="personal && value" class="inherit"
        ><input
          type="checkbox"
          :checked="value.inherit"
          @change="change({ inherit: !value.inherit })"
        />继承全局未修改的属性</label
      >
      <div class="fields">
        <div
          v-for="key in ordered.filter((k) => !advanced(k))"
          :key="key"
          :data-field="key"
          class="field"
        >
          <div class="name">
            <button
              type="button"
              class="variable"
              :title="'复制 ' + variableName(element, key)"
              @click="copyVariable(key)"
            >
              {{ label(key) }}<Copy :size="12" />
            </button>
            <button
              v-if="value?.[key] != null"
              type="button"
              :aria-label="'恢复' + fields[key][0]"
              title="恢复继承"
              @click="set(key)"
            >
              <RotateCcw :size="13" />
            </button>
          </div>
          <select
            v-if="choices[key]"
            :aria-label="fields[key][0]"
            :value="String(value?.[key] ?? '')"
            @change="set(key, ($event.target as HTMLSelectElement).value)"
          >
            <option value="">{{ placeholder(key) }}</option>
            <option
              v-if="
                value?.[key] &&
                !choices[key]?.some(([v]) => v === String(value?.[key]))
              "
              :value="value[key]"
            >
              {{ value[key] }}
            </option>
            <option v-for="[v, label] of choices[key]" :key="v" :value="v">
              {{ label }}
            </option>
          </select>
          <div v-else class="input-line">
            <el-color-picker
              v-if="isColor(key) && !dual(key)"
              show-alpha
              size="small"
              :aria-label="'选择' + fields[key][0]"
              :model-value="info.colors[key]"
              @change="set(key, $event)"
            />
            <input
              :aria-label="label(key)"
              :value="value?.[key]"
              :placeholder="placeholder(key)"
              :title="String(value?.[key] || placeholder(key))"
              @input="set(key, ($event.target as HTMLInputElement).value)"
            />
            <el-popover
              placement="bottom-end"
              trigger="click"
              :width="key === 'borderRadius' ? 240 : 182"
            >
              <template #reference
                ><button type="button" :aria-label="fields[key][0] + '预设'">
                  <ChevronDown :size="15" /></button
              ></template>
              <div class="preset-list">
                <div v-if="key === 'borderRadius' && corners" class="parts">
                  <label v-for="(v, i) in corners" :key="i"
                    >{{ ["左上", "右上", "右下", "左下"][i] }}
                    <input
                      :value="v"
                      @change="
                        setCorner(
                          i,
                          ($event.target as HTMLInputElement).value.trim()
                        )
                      "
                    />
                  </label>
                </div>
                <button
                  v-if="isColor(key) && !dual(key)"
                  type="button"
                  @click="setPair(key)"
                >
                  明暗双色
                </button>
                <button
                  v-if="dual(key)"
                  type="button"
                  @click="set(key, dual(key)?.[0])"
                >
                  使用浅色值
                </button>
                <button
                  v-if="dual(key)"
                  type="button"
                  @click="set(key, dual(key)?.[1])"
                >
                  使用深色值
                </button>
                <button type="button" @click="set(key)">恢复继承</button>
                <button
                  type="button"
                  v-for="[label, v] of isColor(key)
                    ? colorChoices
                    : presets[key]?.map((v) => [v, v])"
                  :key="v"
                  @click="set(key, v)"
                >
                  <i v-if="isColor(key)" :style="{ background: v }" />{{
                    label
                  }}
                </button>
              </div>
            </el-popover>
          </div>
          <div v-if="isColor(key) && dual(key)" class="dual">
            <div v-for="(part, i) in dual(key)" :key="i" class="input-line">
              <component :is="i ? Moon : Sun" :size="14" />
              <el-color-picker
                show-alpha
                size="small"
                :aria-label="(i ? '深色' : '浅色') + label(key)"
                :model-value="info.pairs[key]?.[i]"
                @change="setPair(key, i, $event)"
              />
              <input
                :aria-label="(i ? '深色' : '浅色') + label(key) + '值'"
                :value="part"
                :title="part"
                @change="
                  setPair(
                    key,
                    i,
                    ($event.target as HTMLInputElement).value.trim()
                  )
                "
              />
            </div>
          </div>
        </div>
      </div>
      <details
        v-if="ordered.some(advanced)"
        :open="!!(value?.textShadow || value?.boxShadow)"
      >
        <summary>阴影与发光</summary>
        <div
          v-for="key in ordered.filter(advanced)"
          :key="key"
          :data-field="key"
          class="shadow"
        >
          <div class="name">
            <button
              type="button"
              :title="'复制 ' + variableName(element, key)"
              @click="copyVariable(key)"
            >
              {{ fields[key][0] }}<Copy :size="12" />
            </button>
            <button
              type="button"
              @click="set(key, '0 0 8px var(--primary-color)')"
            >
              发光
            </button>
            <button
              type="button"
              @click="
                set(
                  key,
                  '0 2px 5px color-mix(in srgb, var(--text-color) 22%, transparent)'
                )
              "
            >
              柔和
            </button>
            <button type="button" title="恢复继承" @click="set(key)">
              <RotateCcw :size="13" />
            </button>
          </div>
          <input
            :aria-label="fields[key][0]"
            :value="value?.[key]"
            :placeholder="placeholder(key)"
            @input="set(key, ($event.target as HTMLInputElement).value)"
          />
          <template v-if="shadowParts(key)">
            <div class="parts">
              <label v-for="(v, i) in shadowParts(key)?.lengths" :key="i"
                >{{ ["水平", "垂直", "模糊", "扩展"][i] }}
                <input
                  type="number"
                  :value="v"
                  :min="i === 2 ? 0 : undefined"
                  @change="
                    adjustShadow(
                      key,
                      i,
                      ($event.target as HTMLInputElement).value
                    )
                  "
                />
              </label>
            </div>
            <div class="shadow-color">
              <el-color-picker
                show-alpha
                size="small"
                :model-value="
                  shadowParts(key)?.color.startsWith('var(')
                    ? undefined
                    : shadowParts(key)?.color
                "
                @change="adjustShadow(key, -2, $event || 'currentColor')"
              />
              <span>{{ shadowParts(key)?.color }}</span>
              <label v-if="key === 'boxShadow'"
                ><input
                  type="checkbox"
                  :checked="shadowParts(key)?.inset"
                  @change="adjustShadow(key, -1, '')"
                />内阴影</label
              >
            </div>
          </template>
        </div>
      </details>
    </template>
  </div>
</template>
<style scoped>
.inspector {
  padding: 14px 16px;
  font-size: 13px;
  line-height: 1.45;
  min-width: 0;
}
.item-heading,
.name,
.input-line,
.inherit,
button {
  display: flex;
  align-items: center;
  gap: 6px;
}
.item-heading {
  gap: 10px;
  margin-bottom: 12px;
}
.item-heading strong {
  font-size: 15px;
  margin-right: auto;
}
.dual {
  grid-column: 1/-1;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
}
.dual svg {
  color: var(--text-color-secondary);
  flex-shrink: 0;
}
.inspect-bar,
.behavior,
.sources {
  font-size: 12px;
  color: var(--text-color-secondary);
  margin-bottom: 10px;
  overflow-wrap: anywhere;
}
.inspect-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
}
.inspect-bar button {
  color: var(--primary-color);
  padding-inline: 0;
}
.low {
  color: var(--el-color-warning);
}
.sources div {
  display: grid;
  gap: 3px;
  border-top: 1px solid var(--border-color);
  padding: 8px 0;
}
.sources b,
.sources span:last-child {
  color: var(--text-color);
}
.inherit {
  margin-bottom: 10px;
  color: var(--text-color-secondary);
  accent-color: var(--primary-color);
}
.fields {
  display: grid;
  gap: 8px;
}
.field {
  display: grid;
  align-items: center;
  grid-template-columns: 86px minmax(0, 1fr);
  gap: 6px;
}
.field .name {
  gap: 0;
}
.field .variable {
  gap: 3px;
  white-space: nowrap;
}
.field .variable svg {
  visibility: hidden;
}
.field .variable:is(:hover, :focus-visible) svg {
  visibility: visible;
}
.field .input-line {
  gap: 3px;
  padding: 0 3px;
}
button {
  font: inherit;
  font-size: 12px;
  background: transparent;
  color: var(--text-color-secondary);
  border: 0;
  border-radius: 5px;
  cursor: pointer;
  padding: 3px;
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
button:hover:enabled {
  color: var(--primary-color);
  background: var(--hover-bg);
}
.name {
  min-height: 26px;
  margin-bottom: 2px;
}
.name button:first-child {
  margin-right: auto;
  padding-left: 0;
  color: var(--text-color);
}
.variable svg {
  opacity: 0.45;
}
.input-line,
select,
.shadow > input,
.parts input {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  box-sizing: border-box;
  min-width: 0;
  width: 100%;
  padding: 0 6px;
  height: 32px;
  background: var(--input-bg);
  color: var(--text-color);
  font: inherit;
}
.input-line:focus-within,
select:focus,
.shadow input:focus {
  outline: 1px solid var(--primary-color);
  outline-offset: -1px;
}
.input-line input {
  flex: 1;
  width: 0;
  min-width: 0;
  font: inherit;
  background: none;
  color: inherit;
  border: none;
  outline: none;
}
input::placeholder {
  color: var(--text-color-secondary);
  opacity: 0.8;
}
option {
  background: var(--el-bg-color);
  color: var(--text-color);
}
.preset-list button {
  width: 100%;
  padding: 6px;
  gap: 8px;
}
.preset-list i {
  width: 14px;
  height: 14px;
  border: 1px solid var(--border-color);
  border-radius: 50%;
}
details {
  margin-top: 16px;
  border-top: 1px solid var(--border-color);
  padding: 12px 0;
}
summary {
  cursor: pointer;
  color: var(--text-color-secondary);
}
.shadow {
  margin-top: 10px;
}
.parts {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  margin-block: 8px;
  font-size: 12px;
}
.parts input {
  margin-top: 4px;
  padding: 0 4px;
}
.shadow-color {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.shadow-color span {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
