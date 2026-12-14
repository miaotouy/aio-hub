<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref, watch } from "vue";
import type {
  SidebarPortraitSettings,
  PortraitState,
} from "@/shared/chat/types/settings";
import {
  initialPortrait,
  useSidebarPortrait,
} from "../workspace/sidebarPortrait";
import SidebarPortrait from "../workspace/SidebarPortrait.vue";
import {
  Image as ImageIcon,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignStartHorizontal,
  AlignCenterHorizontal,
  AlignEndHorizontal,
} from "lucide-vue-next";
const profiles = defineModel<Record<string, SidebarPortraitSettings>>({
  required: true,
});
const editing = ref(false);
const state = ref<PortraitState>("idle");
const states = {
  idle: "默认",
  thinking: "思考",
  tool: "执行工具",
  reply: "回复",
  error: "请求失败",
};
const { agent, config, options, src } = useSidebarPortrait(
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
function update(patch: Partial<SidebarPortraitSettings>) {
  if (!agent.value) return;
  profiles.value = {
    ...profiles.value,
    [agent.value.id]: { ...config.value, ...patch },
  };
}
function choose(key?: string) {
  const images = { ...config.value.images };
  if (key) images[state.value] = key;
  else delete images[state.value];
  update({ images });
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
    <div class="preview-column">
      <div class="mock-pane">
        <div
          v-if="src"
          class="mock-image"
          :class="{ above: config.order === 'top' }"
          :style="{ height: config.height + '%' }"
        >
          <SidebarPortrait
            :config="config"
            :src="src"
            :editing="editing"
            @adjust="update"
          />
        </div>
        <div class="mock-actions">
          <span
            v-for="title in ['Agent 参数', '后台任务', '子会话']"
            :key="title"
            >{{ title }}</span
          >
        </div>
      </div>
      <el-button
        :disabled="!src"
        :type="editing ? 'primary' : 'default'"
        :aria-pressed="editing"
        @click="editing = !editing"
        >{{ editing ? "完成构图" : "编辑构图" }}</el-button
      >
      <small v-if="editing">拖动调整位置，滚轮缩放</small>
    </div>
    <div class="controls">
      <strong>{{ agent?.name || "请先选择智能体" }}</strong>
      <div class="choices">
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
      <small v-if="!options.length"
        >在智能体编辑器的资产管理中添加图片后，即可选择立绘。</small
      >
      <small
        v-else-if="
          config.images[state] &&
          !options.some((o) => o.key === config.images[state])
        "
        >这张图片已移除，请重新选择。</small
      >
      <div class="order-options">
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
      <div class="alignments">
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
      <div v-for="[key, label, min, max] in sliders" :key="key" class="adjust">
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
        @click="update({ ...initialPortrait, images: config.images })"
        >重置构图</el-button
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
  height: clamp(230px, 45vh, 420px);
  display: flex;
  flex-direction: column;
  background: var(--sidebar-bg);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  overflow: hidden;
}
.mock-image {
  min-height: 0;
  order: 1;
  margin-top: auto;
}
.mock-image.above {
  order: -1;
  margin: 0;
}
.mock-image .portrait {
  height: 100%;
}
.mock-actions {
  flex: none;
  display: grid;
  padding: 10px 14px;
  gap: 6px;
  font-size: 12px;
}
.mock-actions span {
  line-height: 1.6;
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
    position: static;
  }
  .mock-pane {
    max-width: 210px;
    height: 240px;
  }
  .adjust {
    gap: 10px;
    grid-template-columns: 60px minmax(0, 1fr) 72px;
  }
}
</style>
