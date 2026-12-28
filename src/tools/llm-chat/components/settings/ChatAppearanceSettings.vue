<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from "vue";
import { cloneDeep } from "lodash-es";
import { useElementSize } from "@vueuse/core";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { useTheme } from "@/composables/useTheme";
import type { AppearanceBook } from "@/shared/chat/appearance";
import { builtinProfiles } from "@/appearance/presets";
import { compileAppearance, emptyBook } from "@/appearance/compile";
import AppearancePreview from "@/appearance/AppearancePreview.vue";

const AppearanceEditor = defineAsyncComponent(
  () => import("@/appearance/AppearanceEditor.vue")
);
const model = defineModel<AppearanceBook>();
const book = computed(() => model.value ?? emptyBook());
const ir = computed(() => compileAppearance(book.value, builtinProfiles));
const { isDark } = useTheme();
const section = ref<HTMLElement>();
const { width } = useElementSize(section);
const editing = ref(false);
const draft = ref<AppearanceBook>(emptyBook());

function openEditor() {
  draft.value = cloneDeep(book.value);
  editing.value = true;
}
function apply() {
  // 外观与其他聊天设置共用父表单的版本和自动保存队列。
  model.value = draft.value;
  editing.value = false;
}
</script>
<template>
  <div ref="section" class="chat-presets">
    <div class="preset-controls">
      <el-select
        aria-label="全局聊天预设"
        :model-value="book.activeId"
        @change="(activeId: string) => (model = { ...book, activeId })"
      >
        <el-option label="应用默认" value="none" />
        <el-option
          v-for="p in [...builtinProfiles, ...book.profiles]"
          :key="p.id"
          :label="p.name"
          :value="p.id"
        />
      </el-select>
      <el-button @click="openEditor">管理预设与壁纸</el-button>
    </div>
    <el-switch
      active-text="允许聊天外观延伸到标题栏和模块导航"
      :model-value="book.allowShell !== false"
      @change="model = { ...book, allowShell: !!$event }"
    />
    <AppearancePreview
      :ir="ir"
      activity="idle"
      :dark="isDark"
      :window-width="width > 0 && width < 520 ? 600 : 1280"
      :detached="false"
    />
    <BaseDialog
      v-model="editing"
      title="管理聊天预设与壁纸"
      width="min(1440px, 96vw)"
      max-width="96vw"
      height="88vh"
      :close-on-backdrop-click="false"
      dialog-class="chat-preset-editor"
    >
      <AppearanceEditor v-model="draft" />
      <template #footer>
        <el-button @click="editing = false">取消</el-button>
        <el-button type="primary" @click="apply">应用</el-button>
      </template>
    </BaseDialog>
  </div>
</template>
<style scoped>
.chat-presets {
  display: grid;
  width: 100%;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  --preview-height: clamp(220px, 38vh, 400px);
}
.preset-controls {
  display: flex;
  gap: 12px;
  align-items: center;
}
.preset-controls .el-select {
  flex: 1;
  min-width: 0;
}
</style>
