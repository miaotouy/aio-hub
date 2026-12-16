<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from "vue";
import { FilePlus2, Search } from "lucide-vue-next";
import Avatar from "@/components/common/Avatar.vue";
import { useAgentPresets } from "@/composables/useAgentPresets";
import { AgentCategoryLabels, type AgentPreset } from "@/shared/agents/types";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { prepareAgentPreset } from "../../services/prepareAgentPreset";
import AgentPresetPreview from "./AgentPresetPreview.vue";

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
const section = ref("概览");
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
watch(
  () => selected.value?.id,
  () => {
    section.value = "概览";
  }
);
const sections = computed(() => [
  "概览",
  ...(selected.value?.greetings?.length ? ["开局"] : []),
  "角色指令",
]);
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
      <section
        :key="selected.id"
        class="detail"
        :aria-label="selected.displayName || selected.name"
      >
        <header class="identity">
          <Avatar
            :src="selected.icon"
            :alt="selected.name"
            :size="54"
            shape="square"
            :radius="10"
          />
          <div class="title">
            <h3>{{ selected.displayName || selected.name }}</h3>
            <div class="meta">
              <span v-if="selected.category">{{
                AgentCategoryLabels[selected.category]
              }}</span>
              <span v-if="selected.agentVersion"
                >版本 {{ selected.agentVersion }}</span
              >
            </div>
          </div>
          <el-button
            v-if="selected.presetMessages.length"
            type="primary"
            :loading="preparing"
            @click="useTemplate(selected)"
            >使用此模板</el-button
          >
        </header>
        <el-result
          v-if="!selected.presetMessages.length"
          icon="warning"
          title="模板加载失败"
        >
          <template #extra
            ><el-button :loading="isLoading" @click="loadPresets"
              >重新加载</el-button
            ></template
          >
        </el-result>
        <template v-else>
          <el-segmented
            v-model="section"
            :options="sections"
            aria-label="预览内容"
          />
          <div :key="section" class="preview-scroll">
            <template v-if="section === '概览'">
              <div v-if="selected.tags?.length" class="tags">
                <span v-for="tag in selected.tags" :key="tag">{{ tag }}</span>
              </div>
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
            <AgentTemplateGreetings
              v-if="section === '开局'"
              :preset="selected"
            />
            <AgentPresetPreview v-else :config="selected" :section="section" />
          </div>
        </template>
      </section>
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
.library-tools,
.identity,
.tags,
.meta {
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
.detail {
  background: var(--card-bg);
  border: 1px solid var(--border-color);
  border-radius: 12px;
  backdrop-filter: blur(var(--ui-blur));
}
.catalog,
.preview-scroll {
  overflow: auto;
  scrollbar-gutter: stable;
  scrollbar-color: var(--scrollbar-thumb-color) transparent;
}
.catalog {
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
.entry-copy span,
.meta {
  font-size: 13px;
  color: var(--text-color-secondary);
}
.detail {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  padding: 20px;
  overflow: auto;
}
.title {
  flex: 1;
  min-width: 110px;
  overflow-wrap: anywhere;
}
h3 {
  margin: 0 0 5px;
  font-size: 19px;
}
.detail .el-segmented {
  align-self: flex-start;
  flex-shrink: 0;
}
.preview-scroll {
  min-height: 80px;
  padding-right: 8px;
}
.tags {
  gap: 6px;
  margin-bottom: 12px;
}
.tags span {
  font-size: 12px;
  color: var(--primary-color);
  padding: 3px 7px;
  background: color-mix(in srgb, var(--primary-color) 10%, transparent);
  border-radius: 5px;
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
  .detail {
    padding: 12px;
    gap: 10px;
  }
  .library-tools .el-input {
    max-width: none;
  }
}
</style>
