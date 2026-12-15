<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref, watch, computed, inject } from "vue";
import type {
  SidebarPortraitSettings,
  PortraitState,
} from "@/shared/chat/types/settings";
import {
  initialPortrait,
  useSidebarPortrait,
} from "../workspace/sidebarPortrait";
import ChatSidePaneStartPage from "../workspace/ChatSidePaneStartPage.vue";
import { useElementSize } from "@vueuse/core";
import { CHAT_WORKSPACE_CONTEXT } from "../../types/workspaceContext";
import { useChatAreaContext } from "../../composables/useChatAreaContext";
import {
  Image as ImageIcon,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignStartHorizontal,
  AlignCenterHorizontal,
  AlignEndHorizontal,
} from "lucide-vue-next";
const { handleEditAgent } = useChatAreaContext();
const workspace = inject(CHAT_WORKSPACE_CONTEXT, null);
const frame = ref<HTMLElement>();
const { width, height } = useElementSize(frame);
const paneStyle = computed(() => {
  const w = workspace?.paneWidth.value || 420,
    h = workspace?.paneBodyHeight.value || 680;
  const scale = Math.min(width.value / w, height.value / h);
  return {
    width: w + "px",
    height: h + "px",
    transform: `translate(-50%, -50%) scale(${scale})`,
  };
});
const profiles = defineModel<Record<string, SidebarPortraitSettings>>({
  required: true,
});
const editing = ref(false);
const state = ref<PortraitState>("idle");
watch(state, () => {
  editing.value = false;
});
const states = {
  idle: "默认",
  thinking: "思考",
  tool: "执行工具",
  reply: "回复",
  error: "请求失败",
};
const { agent, base, custom, config, options, src } = useSidebarPortrait(
  () => profiles.value,
  state
);
watch(
  () => agent.value?.id,
  () => {
    editing.value = false;
    state.value = "idle";
  }
);
function write(patch: Partial<SidebarPortraitSettings>) {
  if (!agent.value) return;
  profiles.value = {
    ...profiles.value,
    [agent.value.id]: { ...base.value, ...patch },
  };
}
function setComposition(enabled: boolean) {
  if (state.value === "idle") return;
  const compositions = { ...base.value.compositions };
  const { x, y, align, vertical, scale, opacity, fade } = config.value;
  if (enabled)
    compositions[state.value] = { x, y, align, vertical, scale, opacity, fade };
  else delete compositions[state.value];
  write({ compositions });
}
function update(patch: Partial<SidebarPortraitSettings>) {
  if (!custom.value || patch.height !== undefined || patch.order !== undefined)
    return write(patch);
  write({
    compositions: {
      ...base.value.compositions,
      [state.value]: { ...custom.value, ...patch },
    },
  });
}
function choose(key?: string) {
  const images = { ...base.value.images };
  if (key) images[state.value] = key;
  else delete images[state.value];
  write({ images });
  editing.value = false;
}
function resetComposition() {
  if (custom.value) return setComposition(false);
  write({ ...initialPortrait, images: base.value.images });
}
const sliders = [
  ["height", "区域高度", 15, 85],
  ["scale", "缩放", 20, 400],
  ["x", "水平偏移", -100, 100],
  ["y", "垂直偏移", -100, 100],
  ["opacity", "不透明度", 0, 100],
  ["fade", "下缘渐隐", 0, 100],
] as const;
const horizontal = { left: AlignLeft, center: AlignCenter, right: AlignRight };
const vertical = {
  top: AlignStartHorizontal,
  center: AlignCenterHorizontal,
  bottom: AlignEndHorizontal,
};
</script>
<template>
  <div class="portrait-settings">
    <div v-if="src" class="preview-column">
      <div ref="frame" class="mock-pane">
        <ChatSidePaneStartPage
          class="scaled-pane"
          :style="paneStyle"
          :preview="{ config, src, editing }"
          @adjust="update"
        />
      </div>
      <el-button
        :type="editing ? 'primary' : 'default'"
        :aria-pressed="editing"
        @click="editing = !editing"
        >{{ editing ? "完成构图" : "编辑构图" }}</el-button
      >
      <small v-if="editing">拖动调整位置，滚轮缩放</small>
    </div>
    <div class="controls">
      <strong>{{ agent?.name || "请先选择智能体" }}</strong>
      <div
        class="choices"
        data-portrait-field="角色状态 默认 思考 执行工具 回复 请求失败 图片"
      >
        <el-select v-model="state" aria-label="角色状态"
          ><el-option
            v-for="(label, key) in states"
            :key="key"
            :value="key"
            :label="label"
        /></el-select>
        <el-select
          :model-value="config.images[state]"
          aria-label="立绘图片"
          clearable
          filterable
          :disabled="!options.length"
          :placeholder="state === 'idle' ? '选择角色图片' : '沿用默认立绘'"
          @update:model-value="choose"
          ><el-option
            v-for="image in options"
            :key="image.key"
            :label="image.label"
            :value="image.key"
        /></el-select>
      </div>
      <el-button
        v-if="agent && !options.length"
        link
        type="primary"
        @click="handleEditAgent({ sectionId: 'character.assets' })"
        >去角色资产添加图片</el-button
      >
      <small
        v-else-if="
          config.images[state] &&
          !options.some((o) => o.key === config.images[state])
        "
        >这张图片已移除，请重新选择。</small
      >
      <el-switch
        v-if="
          state !== 'idle' &&
          options.some((o) => o.key === config.images[state])
        "
        active-text="为此状态单独构图"
        :model-value="!!custom"
        @change="setComposition(Boolean($event))"
      />
      <div class="order-options" data-portrait-field="操作区 顺序 位置">
        <button
          v-for="order in ['top', 'bottom'] as const"
          :key="order"
          type="button"
          :disabled="!agent"
          :aria-pressed="config.order === order"
          @click="update({ order })"
        >
          <span class="sample" :class="order"
            ><ImageIcon :size="17" /><i /></span
          >立绘在{{ order === "top" ? "上" : "下" }}
        </button>
      </div>
      <div class="alignments" data-portrait-field="对齐">
        <el-radio-group
          :model-value="config.align"
          size="small"
          aria-label="水平对齐"
          :disabled="!agent"
          @update:model-value="
            (v: string | number | boolean) =>
              update({ align: v as SidebarPortraitSettings['align'] })
          "
          ><el-radio-button
            v-for="(icon, key) in horizontal"
            :key="key"
            :value="key"
            :aria-label="{ left: '靠左', center: '居中', right: '靠右' }[key]"
            ><component :is="icon" :size="15" /></el-radio-button
        ></el-radio-group>
        <el-radio-group
          :model-value="config.vertical"
          size="small"
          aria-label="垂直对齐"
          :disabled="!agent"
          @update:model-value="
            (v: string | number | boolean) =>
              update({ vertical: v as SidebarPortraitSettings['vertical'] })
          "
          ><el-radio-button
            v-for="(icon, key) in vertical"
            :key="key"
            :value="key"
            :aria-label="{ top: '靠上', center: '居中', bottom: '靠下' }[key]"
            ><component :is="icon" :size="15" /></el-radio-button
        ></el-radio-group>
      </div>
      <div
        v-for="[key, label, min, max] in sliders"
        :key="key"
        class="adjust"
        :data-portrait-field="label"
      >
        <span>{{ label }}</span
        ><el-slider
          :model-value="config[key]"
          :aria-label="label"
          :min="min"
          :max="max"
          :disabled="!agent"
          @update:model-value="
            (v: number | number[]) =>
              typeof v === 'number' && update({ [key]: v })
          "
        />
        <el-input-number
          :model-value="config[key]"
          :aria-label="label + '百分比'"
          :min="min"
          :max="max"
          :precision="0"
          :controls="false"
          size="small"
          :disabled="!agent"
          @change="(v: number | undefined) => v != null && update({ [key]: v })"
          ><template #suffix>%</template></el-input-number
        >
      </div>
      <el-button
        link
        type="primary"
        :disabled="!agent"
        @click="resetComposition"
        >{{ custom ? "恢复共用构图" : "重置构图" }}</el-button
      >
    </div>
  </div>
</template>
<style scoped>
.portrait-settings {
  display: grid;
  width: 100%;
  grid-template-columns: minmax(170px, 38%) minmax(0, 1fr);
  gap: 24px;
  align-items: start;
}
.preview-column {
  display: grid;
  gap: 10px;
  justify-items: center;
  position: sticky;
  top: 0;
}
.mock-pane {
  width: 100%;
  height: clamp(200px, 48vh, 480px);
  position: relative;
  overflow: hidden;
}
.scaled-pane {
  position: absolute;
  top: 50%;
  left: 50%;
  background: var(--sidebar-bg);
  border: 1px solid var(--border-color);
  border-radius: 10px;
}
.search-highlight {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
  border-radius: 4px;
}
.portrait-settings:not(:has(.mock-pane)) {
  grid-template-columns: minmax(0, 1fr);
}
.controls {
  display: grid;
  gap: 10px;
  min-width: 0;
  justify-items: start;
  grid-template-columns: minmax(0, 1fr);
}
.controls strong {
  overflow-wrap: anywhere;
}
.choices {
  width: 100%;
  display: grid;
  gap: 8px;
  grid-template-columns: 112px minmax(0, 1fr);
}
.order-options,
.alignments {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.order-options button {
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 10px;
  background: var(--input-bg);
  border: 1px solid var(--border-color);
  color: var(--text-color);
  border-radius: 7px;
  padding: 7px 12px;
}
.order-options button[aria-pressed="true"] {
  border-color: var(--el-color-primary);
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 8%, transparent);
}
.sample {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.sample.bottom {
  flex-direction: column-reverse;
}
.sample i {
  height: 4px;
  border-block: 2px solid currentColor;
  opacity: 0.5;
}
.adjust {
  display: grid;
  align-items: center;
  grid-template-columns: 70px minmax(0, 1fr) 82px;
  gap: 16px;
  width: 100%;
  font-size: 13px;
}
.adjust .el-input-number {
  width: 100%;
}
small {
  color: var(--text-color-secondary);
  line-height: 1.5;
}
@container settings-page (max-width:570px) {
  .portrait-settings {
    grid-template-columns: minmax(0, 1fr);
  }
  .preview-column {
    z-index: 2;
    background: var(--floating-card-bg);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .mock-pane {
    max-width: 46%;
    height: clamp(100px, calc(35vh - 90px), 195px);
  }
  .adjust {
    gap: 10px;
    grid-template-columns: 60px minmax(0, 1fr) 72px;
  }
}
</style>
