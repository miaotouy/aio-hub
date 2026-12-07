<script setup lang="ts">
import { computed, ref, toRefs } from "vue";
import { Search, BookOpen, ExternalLink } from "lucide-vue-next";
import { openUrl } from "@/platform/native/opener";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { WebSearchItem } from "@/llm-apis/adapters/deepseek/tool-protocol";
import type { FetchResult } from "../../types";
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
import { RendererVersion } from "@/shared/rich-text/types";
import { useWebDistilleryStore } from "../../stores/store";
import { useDistilleryTask } from "../../composables/useDistilleryTask";
import DeepSeekChannelConfig from "../settings/DeepSeekChannelConfig.vue";
import DistilleryTaskStatus from "../distillery/DistilleryTaskStatus.vue";
const store = useWebDistilleryStore();
const { getEnabledProfileByType, isLoaded } = useLlmProfiles();
const errorHandler = createModuleErrorHandler("web-distillery/search");
const { query, count, needContent, results, selectedIndex, hasSearched } =
  toRefs(store.search);
const selected = computed(() => results.value[selectedIndex.value]);
const error = ref("");
const profile = computed(() =>
  getEnabledProfileByType("deepseek", store.config.deepseek.profileId)
);
const visible = () => store.activeTab === "search";
const searchTask = useDistilleryTask<{ results: WebSearchItem[] }>(
  "search",
  visible,
  (response) => {
    results.value = response.results;
    selectedIndex.value = 0;
    hasSearched.value = true;
  }
);
const sourceTask = useDistilleryTask<FetchResult>("source", visible, (page) => {
  store.setResult(page);
  store.setUrl(page.url);
  store.activeTab = "workbench";
});
const {
  pending: loading,
  stopping: searchStopping,
  error: searchError,
  message: searchMessage,
  reconnectable: searchReconnectable,
} = searchTask;
const {
  pending: reading,
  stopping: sourceStopping,
  error: sourceError,
  message: sourceMessage,
  reconnectable: sourceReconnectable,
} = sourceTask;
function sourceName(item: WebSearchItem) {
  return item.siteName || new URL(item.url).hostname;
}
async function runSearch() {
  if (
    loading.value ||
    reading.value ||
    !isLoaded.value ||
    !profile.value ||
    !query.value.trim()
  )
    return;
  error.value = "";
  await searchTask.run("searchWebData", {
    query: query.value,
    count: count.value,
    needContent: needContent.value,
  });
}
async function readSelected() {
  const item = selected.value;
  if (!item || reading.value || loading.value) return;
  error.value = "";
  await sourceTask.run("fetchSourceData", item);
}
async function openSource() {
  if (!selected.value) return;
  try {
    await openUrl(selected.value.url);
  } catch (cause) {
    errorHandler.handle(cause, { userMessage: "打开来源失败" });
  }
}
</script>

<template>
  <section class="search-workbench" aria-label="网页搜索工作区">
    <form class="search-toolbar" @submit.prevent="runSearch">
      <el-input
        v-model="query"
        aria-label="搜索词"
        placeholder="搜索网页，支持 site:、lang:、after:"
        :disabled="loading || reading"
        clearable
      />
      <el-input-number
        v-model="count"
        aria-label="结果数量"
        :min="1"
        :max="50"
        :precision="0"
        :disabled="loading || reading"
        controls-position="right"
      />
      <el-checkbox v-model="needContent" :disabled="loading || reading"
        >附带正文</el-checkbox
      >
      <el-button
        type="primary"
        :icon="Search"
        native-type="submit"
        :loading="loading"
        :disabled="reading || !isLoaded || !profile || !query.trim()"
        >搜索</el-button
      >
      <el-button
        v-if="loading"
        :disabled="searchStopping"
        @click="searchTask.stop"
        >{{ searchStopping ? "正在停止" : "停止搜索" }}</el-button
      >
    </form>
    <DistilleryTaskStatus
      :message="searchMessage"
      :error="searchError"
      :reconnectable="searchReconnectable"
      @reconnect="searchTask.reconnect"
      @dismiss="searchTask.dismiss"
    />
    <DistilleryTaskStatus
      :message="sourceMessage"
      :error="sourceError"
      :reconnectable="sourceReconnectable"
      @reconnect="sourceTask.reconnect"
      @dismiss="sourceTask.dismiss"
    />
    <div class="connection-bar">
      <DeepSeekChannelConfig
        :disabled="loading || reading"
        @change="error = ''"
      />
      <span class="billing-note">搜索与抓取按调用次数计费</span>
    </div>
    <el-alert
      v-if="error"
      :title="error"
      type="error"
      :closable="false"
      show-icon
    />
    <div class="search-panels">
      <aside class="results-panel" aria-label="搜索结果">
        <header class="panel-heading">
          搜索结果 <span v-if="hasSearched">{{ results.length }} 条</span>
        </header>
        <div v-if="loading" class="inline-state" role="status">
          正在搜索网页…
        </div>
        <div v-else-if="!results.length" class="inline-state">
          {{
            hasSearched
              ? "没有找到匹配网页，可以调整关键词或搜索条件。"
              : "输入关键词后，来源列表会显示在这里。"
          }}
        </div>
        <button
          v-for="(item, index) in results"
          :key="item.url + index"
          class="result-item"
          :class="{ selected: selectedIndex === index }"
          :aria-pressed="selectedIndex === index"
          @click="selectedIndex = index"
        >
          <strong>{{ item.title || item.url }}</strong>
          <span class="result-origin"
            >{{ sourceName(item)
            }}<template v-if="item.date">
              · {{ new Date(item.date).toLocaleDateString() }}</template
            ></span
          >
          <span class="result-snippet">{{ item.snippet || item.summary }}</span>
        </button>
      </aside>
      <main class="reading-panel" aria-label="来源预览">
        <header class="preview-toolbar">
          <span class="preview-title">{{ selected?.title || "来源预览" }}</span>
          <el-button
            :icon="ExternalLink"
            :disabled="!selected"
            @click="openSource"
            >打开来源</el-button
          >
          <el-button
            type="primary"
            :icon="BookOpen"
            :disabled="!selected || loading"
            :loading="reading"
            @click="readSelected"
            >{{ selected?.content ? "查看正文" : "提取正文" }}</el-button
          >
          <el-button
            v-if="reading"
            :disabled="sourceStopping"
            @click="sourceTask.stop"
            >{{ sourceStopping ? "正在停止" : "停止提取" }}</el-button
          >
        </header>
        <div v-if="selected" class="preview-body">
          <div class="source-url">{{ selected.url }}</div>
          <RichTextRenderer
            :content="selected.content || selected.summary || selected.snippet"
            :version="RendererVersion.V1_MARKDOWN_IT"
            :enable-enter-animation="false"
          />
        </div>
        <div v-else class="inline-state">
          选择左侧来源，阅读摘要或提取完整正文。
        </div>
      </main>
    </div>
  </section>
</template>

<style scoped>
.search-workbench {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  color: var(--text-color);
  background: var(--container-bg);
}
.search-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  flex-wrap: wrap;
}
.search-toolbar > .el-input {
  flex: 1;
  min-width: 240px;
}
.search-toolbar > .el-input-number {
  width: 100px;
}
.connection-bar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 4px 16px;
  font-size: 12px;
  color: var(--text-color-light);
  flex-wrap: wrap;
}
.billing-note {
  margin-left: auto;
}
.search-panels {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(250px, 34%) minmax(0, 1fr);
  border-top: var(--border-width) solid var(--border-color);
}
.results-panel {
  min-height: 0;
  overflow: auto;
  border-right: var(--border-width) solid var(--border-color);
  background: var(--sidebar-bg);
}
.panel-heading {
  display: flex;
  justify-content: space-between;
  padding: 14px 16px;
  font-size: 13px;
  border-bottom: var(--border-width) solid var(--border-color);
}
.result-item {
  width: 100%;
  text-align: left;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--text-color);
  background: transparent;
  border: 0;
  border-bottom: var(--border-width) solid var(--border-color);
  cursor: pointer;
  font: inherit;

  position: relative;
}
.result-item:hover {
  background: var(--hover-bg);
}
.result-item.selected {
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
}
.result-item:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -2px;
}
.result-item strong {
  font-size: 14px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.result-origin,
.result-snippet {
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-color-light);
  overflow-wrap: anywhere;
}
.result-snippet {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.reading-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.preview-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: var(--border-width) solid var(--border-color);
  flex-wrap: wrap;
}
.preview-title {
  flex: 1;
  min-width: 100px;
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.preview-body {
  padding: 20px 24px;
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.source-url {
  font-size: 12px;
  margin-bottom: 16px;
  color: var(--text-color-light);
  overflow-wrap: anywhere;
}
.inline-state {
  padding: 24px 16px;
  font-size: 13px;
  line-height: 1.8;
  color: var(--text-color-light);
}
@media (max-width: 800px) {
  .search-panels {
    grid-template-columns: minmax(200px, 40%) minmax(0, 1fr);
  }
  .billing-note {
    margin-left: 0;
  }
}

.result-item.selected::before {
  content: "";
  position: absolute;
  inset-inline-start: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 3px;
  height: 22px;
  max-height: 50%;
  border-radius: 99px;
  background: var(--primary-color);
  pointer-events: none;
}
</style>
