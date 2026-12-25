<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from "vue";
import { FilePlus2, Search } from "lucide-vue-next";
import Avatar from "@/components/common/Avatar.vue";
import { useAgentPresets } from "@/composables/useAgentPresets";
import { AgentCategoryLabels, type AgentPreset } from "@/shared/agents/types";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { prepareAgentPreset } from "../../services/prepareAgentPreset";
import AgentPresetDetail from "./AgentPresetDetail.vue";

const AgentTemplateGreetings = defineAsyncComponent(
  () => import("./AgentTemplateGreetings.vue")
);
defineProps<{ externalToolbar?: boolean }>();
const emit = defineEmits<{
  select: [preset: AgentPreset];
  blank: [];
}>();
const { presets, allCategories, isLoading, loadPresets } = useAgentPresets();
const errorHandler = createModuleErrorHandler("agent-manager/presets");
const query = defineModel<string>("query", { default: "" });
const category = defineModel<string>("category", { default: "" });
const selectedId = ref("");
const preparing = ref(false);
defineExpose({ preparing, allCategories });
const filtered = computed(() => {
  const keyword = query.value.trim().toLowerCase();
  return presets.value.filter((p) => {
    if (category.value && p.category !== category.value) return false;
    return (
      !keyword ||
      [
        p.name,
        p.displayName,
        p.description,
        p.category,
        p.category && AgentCategoryLabels[p.category],
        ...(p.tags ?? []),
      ].some((value) => value?.toLowerCase().includes(keyword))
    );
  });
});
const selected = computed(
  () =>
    filtered.value.find((p) => p.id === selectedId.value) ?? filtered.value[0]
);
const images = computed(
  () => selected.value?.assets?.filter((a) => a.type === "image") ?? []
);
const imageUrls = computed(() => images.value.map((a) => a.path));

async function useTemplate(preset: AgentPreset) {
  if (preparing.value) return;
  preparing.value = true;
  try {
    await prepareAgentPreset(preset);
    emit("select", preset);
  } catch (error) {
    errorHandler.error(error, "准备模板资料失败");
  } finally {
    preparing.value = false;
  }
}
</script>

<template>
  <section
    class="library"
    aria-label="模板库"
    data-testid="agent-template-library"
  >
    <div v-if="!externalToolbar" class="library-tools">
      <el-input
        v-model="query"
        :prefix-icon="Search"
        placeholder="搜索模板名称、描述或标签"
        aria-label="搜索模板"
        clearable
        :disabled="preparing"
      />
      <el-select
        v-model="category"
        placeholder="全部分类"
        aria-label="模板分类"
        clearable
        :disabled="preparing"
      >
        <el-option
          v-for="cat in allCategories"
          :key="cat"
          :value="cat"
          :label="AgentCategoryLabels[cat] || cat"
        />
      </el-select>
      <el-button
        :icon="FilePlus2"
        data-testid="agent-create-blank"
        :disabled="preparing"
        @click="emit('blank')"
        >从空白创建</el-button
      >
    </div>
    <div v-if="selected" class="browser">
      <div class="catalog" aria-label="可用模板">
        <button
          v-for="preset in filtered"
          :key="preset.id"
          type="button"
          class="entry"
          :aria-pressed="selected.id === preset.id"
          :disabled="preparing"
          @click="selectedId = preset.id"
        >
          <Avatar
            :src="preset.icon"
            :alt="preset.name"
            :size="42"
            shape="square"
            :radius="8"
          />
          <span class="entry-copy">
            <strong>{{ preset.displayName || preset.name }}</strong>
            <span>{{ preset.description }}</span>
          </span>
        </button>
      </div>
      <AgentPresetDetail
        :key="selected.id"
        class="template-detail"
        :config="selected"
        :avatar="selected.icon || ''"
        :failed="!selected.presetMessages.length"
      >
        <template #action>
          <el-button
            v-if="selected.presetMessages.length"
            type="primary"
            :loading="preparing"
            @click="useTemplate(selected)"
            >使用此模板</el-button
          >
        </template>
        <template #error>
          <el-result icon="warning" title="模板加载失败">
            <template #extra
              ><el-button :loading="isLoading" @click="loadPresets"
                >重新加载</el-button
              ></template
            >
          </el-result>
        </template>
        <template #gallery>
          <div v-if="images.length" class="gallery">
            <el-image
              v-for="(asset, i) in images"
              :key="asset.path"
              :src="asset.path"
              :alt="asset.description || asset.id"
              :title="asset.description || asset.id"
              :preview-src-list="imageUrls"
              :initial-index="i"
              preview-teleported
              fit="contain"
            />
          </div>
        </template>
        <template #greetings>
          <AgentTemplateGreetings :preset="selected" />
        </template>
      </AgentPresetDetail>
    </div>
    <el-empty v-else-if="!isLoading" description="没有匹配的模板">
      <el-button
        @click="
          query = '';
          category = '';
        "
        >清空筛选</el-button
      >
    </el-empty>
    <el-skeleton v-else animated :rows="6" />
  </section>
</template>

<style scoped>
.library {
  container-type: inline-size;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--text-color);
}
.library-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.library-tools .el-input {
  flex: 1 1 190px;
  max-width: 360px;
}
.library-tools .el-select {
  width: 148px;
}
.library-tools .el-button {
  margin-left: auto;
}
.browser {
  display: grid;
  grid-template-columns: minmax(265px, 36%) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 16px;
  min-height: 0;
  flex: 1;
}
.catalog,
.template-detail {
  background: var(--card-bg);
  border: 1px solid var(--border-color);
  border-radius: 12px;
  backdrop-filter: blur(var(--ui-blur));
}
.catalog {
  overflow: auto;
  scrollbar-gutter: stable;
  scrollbar-color: var(--scrollbar-thumb-color) transparent;
  padding: 6px;
}
.entry {
  display: flex;
  gap: 12px;
  align-items: center;
  width: 100%;
  padding: 12px;
  border: 1px solid transparent;
  border-radius: 8px;
  color: inherit;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.entry:hover {
  background: color-mix(in srgb, var(--primary-color) 7%, transparent);
}
.entry[aria-pressed="true"] {
  border-color: color-mix(in srgb, var(--primary-color) 60%, transparent);
  background: color-mix(in srgb, var(--primary-color) 13%, transparent);
}
.entry-copy {
  min-width: 0;
  display: grid;
  gap: 5px;
}
.entry-copy strong,
.entry-copy span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.entry-copy strong {
  font-size: 15px;
  font-weight: 600;
}
.entry-copy span {
  font-size: 13px;
  color: var(--text-color-secondary);
}
.template-detail {
  padding: 20px;
}
.gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(78px, 1fr));
  gap: 8px;
  margin-bottom: 14px;
}
.gallery .el-image {
  width: 100%;
  aspect-ratio: 1;
  border-radius: 6px;
  background: var(--input-bg);
}
@container (max-width: 640px) {
  .browser {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    gap: 10px;
  }
  .catalog {
    display: flex;
    overflow-x: auto;
    scrollbar-gutter: auto;
  }
  .entry {
    width: auto;
    flex: none;
    padding: 6px 10px;
    gap: 8px;
  }
  .entry-copy span {
    display: none;
  }
  .template-detail {
    padding: 12px;
    gap: 10px;
  }
  .library-tools .el-input {
    max-width: none;
  }
}
</style>
