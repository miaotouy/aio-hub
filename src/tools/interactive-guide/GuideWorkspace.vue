<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { ElMessageBox } from "element-plus";
import { BookOpen, Plus, Search, Trash2 } from "lucide-vue-next";
import { open, save } from "@/platform/native/dialog";
import { readTextFile, writeTextFile } from "@/platform/native/fs";
import { useToolsStore } from "@/stores/tools";
import { createConfigManager } from "@/utils/configManager";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
import { actions, parseGuide, type Guide } from "./guide";
import { gettingStarted } from "./gettingStarted";
import GuideReader from "./GuideReader.vue";

const config = createConfigManager<{ version: string; guides: Guide[] }>({
  moduleName: "interactive-guide",
  version: "1.0.0",
  createDefault: () => ({ version: "1.0.0", guides: [] }),
});
const errors = createModuleErrorHandler("interactive-guide");
const tools = useToolsStore();
const route = useRoute();
const guides = ref<Guide[]>([]);
const selected = ref(0);
const saved = computed(() =>
  selected.value ? guides.value[selected.value - 1] : gettingStarted
);
const draft = ref<Guide>();
const guide = computed(() => draft.value ?? saved.value);
const pageId = ref("start");
const page = computed(
  () =>
    guide.value.pages.find((p) => p.id === pageId.value) ?? guide.value.pages[0]
);
const query = ref("");
const ready = ref(false);
const busy = ref(false);
const creating = ref(false);
const preview = ref(false);
const editor = ref<HTMLTextAreaElement>();
const pages = computed(() =>
  guide.value.pages.filter((p) =>
    `${p.title}\n${p.body}`
      .toLowerCase()
      .includes(query.value.trim().toLowerCase())
  )
);
const linkOptions = computed(() => [
  {
    group: "页面",
    items: guide.value.pages
      .filter((p) => p.id !== pageId.value)
      .map((p) => ({ target: "#" + p.id, label: p.title })),
  },
  { group: "常用操作", items: actions },
  {
    group: "工具",
    items: tools.orderedTools.map((t) => ({
      target: "tool:" + t.path,
      label: t.name,
    })),
  },
]);
function select(index: number) {
  selected.value = index;
  draft.value = undefined;
  preview.value = false;
  query.value = "";
  pageId.value = saved.value.pages[0].id;
}
watch(
  () => [route.path, route.query.page],
  () => {
    if (
      route.path !== "/interactive-guide" ||
      typeof route.query.page !== "string" ||
      draft.value
    )
      return;
    const target = gettingStarted.pages.find((p) => p.id === route.query.page);
    if (target) {
      select(0);
      pageId.value = target.id;
    }
  },
  { immediate: true }
);
onMounted(async () => {
  try {
    guides.value = (await config.load({ throwOnError: true })).guides.map(
      parseGuide
    );
    ready.value = true;
  } catch (error) {
    errors.handle(error, {
      userMessage: "读取指南失败，请检查本地指南文件后重新打开",
    });
  }
});
function edit(source?: Guide, asNew = false) {
  creating.value = asNew;
  draft.value = source
    ? JSON.parse(JSON.stringify(source))
    : { title: "新指南", pages: [{ id: "start", title: "首页", body: "" }] };
  if (source === gettingStarted) guide.value.title += " · 副本";
  if (source !== saved.value) pageId.value = guide.value.pages[0].id;
  query.value = "";
  preview.value = false;
}
function addPage() {
  const id = "page-" + crypto.randomUUID().slice(0, 8);
  guide.value.pages.push({ id, title: "新页面", body: "" });
  query.value = "";
  pageId.value = id;
}
async function confirmDelete(name: string) {
  return ElMessageBox.confirm(`确定删除「${name}」？`, "确认删除", {
    type: "warning",
    lockScroll: false,
    confirmButtonText: "删除",
    cancelButtonText: "取消",
  }).then(
    () => true,
    () => false
  );
}
async function removePage() {
  const target = page.value;
  if (
    !draft.value ||
    guide.value.pages.length < 2 ||
    !(await confirmDelete(target.title))
  )
    return;
  guide.value.pages = guide.value.pages.filter((p) => p.id !== target.id);
  pageId.value = guide.value.pages[0].id;
}
function insertLink(target: string) {
  const area = editor.value;
  if (!area) return;
  const label =
    linkOptions.value.flatMap((g) => g.items).find((i) => i.target === target)
      ?.label ?? "";
  const text =
    area.value.slice(area.selectionStart, area.selectionEnd) || label;
  area.setRangeText(
    `[${text.replace(/[\\[\]]/g, "\\$&")}](${target})`,
    area.selectionStart,
    area.selectionEnd,
    "end"
  );
  page.value.body = area.value;
  area.focus();
}
async function persist(next: Guide[], index: number) {
  busy.value = true;
  try {
    await config.save({ version: "1.0.0", guides: next });
    const id = pageId.value;
    guides.value = next;
    select(index);
    if (index && saved.value.pages.some((p) => p.id === id)) pageId.value = id;
  } catch (error) {
    errors.handle(error, { userMessage: "保存指南失败，请重试" });
  } finally {
    busy.value = false;
  }
}
function saveDraft() {
  const next = [...guides.value];
  const index = creating.value ? next.length + 1 : selected.value;
  try {
    next[index - 1] = parseGuide(draft.value);
  } catch (error) {
    customMessage.warning((error as Error).message);
    return;
  }
  void persist(next, index);
}
async function removeGuide() {
  if (selected.value && (await confirmDelete(saved.value.title)))
    await persist(
      guides.value.filter((_, i) => i !== selected.value - 1),
      0
    );
}
const filters = [{ name: "交互指南", extensions: ["json"] }];
async function importGuide() {
  try {
    const path = await open({ filters, multiple: false });
    if (typeof path !== "string") return;
    const data = await readTextFile(path);
    try {
      edit(parseGuide(JSON.parse(data)), true);
    } catch (e) {
      customMessage.error(
        e instanceof SyntaxError ? "请检查指南 JSON 格式" : (e as Error).message
      );
    }
  } catch (error) {
    errors.handle(error, { userMessage: "读取指南文件失败" });
  }
}
async function exportGuide() {
  try {
    const path = await save({ filters, defaultPath: "guide.json" });
    if (path) await writeTextFile(path, JSON.stringify(saved.value, null, 2));
  } catch (error) {
    errors.handle(error, { userMessage: "导出指南失败" });
  }
}
</script>
<template>
  <main class="guide-workspace">
    <div class="toolbar">
      <BookOpen :size="19" />
      <template v-if="!draft">
        <el-select
          :model-value="selected"
          aria-label="选择指南"
          @change="select"
        >
          <el-option
            v-for="(book, i) in [gettingStarted, ...guides]"
            :key="i"
            :value="i"
            :label="book.title"
          />
        </el-select>
        <el-button :disabled="!ready" @click="edit(saved, !selected)">{{
          selected ? "编辑" : "复制并编辑"
        }}</el-button>
        <el-button
          type="primary"
          :disabled="!ready"
          @click="edit(undefined, true)"
          >新建指南</el-button
        >
        <el-button :disabled="!ready" @click="importGuide">导入</el-button>
        <el-button @click="exportGuide">导出</el-button>
        <el-button
          v-if="selected"
          text
          type="danger"
          :disabled="busy"
          @click="removeGuide"
          >删除指南</el-button
        >
      </template>
      <template v-else>
        <el-input
          v-model="draft.title"
          aria-label="指南名称"
          placeholder="指南名称"
          :disabled="busy"
        />
        <el-switch v-model="preview" active-text="预览" />
        <el-button type="primary" :loading="busy" @click="saveDraft"
          >保存指南</el-button
        >
        <el-button :disabled="busy" @click="select(selected)">取消</el-button>
      </template>
    </div>
    <div class="panes">
      <aside>
        <el-input
          v-model="query"
          clearable
          :prefix-icon="Search"
          placeholder="搜索标题和正文"
        />
        <div class="contents">
          目录<el-button
            v-if="draft && !preview"
            link
            type="primary"
            :icon="Plus"
            @click="addPage"
            >添加页面</el-button
          >
        </div>
        <button
          v-for="item in pages"
          :key="item.id"
          class="chapter"
          :aria-current="page.id === item.id ? 'page' : undefined"
          @click="pageId = item.id"
        >
          {{ item.title || "未命名页" }}
        </button>
        <p v-if="!pages.length">没有匹配的页面</p>
      </aside>
      <section v-if="draft && !preview" class="editor" v-loading="busy">
        <div class="line">
          <el-input
            v-model="page.title"
            aria-label="页面标题"
            placeholder="页面标题"
          /><el-button
            :icon="Trash2"
            :disabled="guide.pages.length === 1"
            @click="removePage"
            >删除页面</el-button
          >
        </div>
        <div class="line">
          <el-select
            :model-value="null"
            filterable
            placeholder="插入页面或工具链接"
            @change="insertLink"
          >
            <el-option-group
              v-for="group in linkOptions"
              :key="group.group"
              :label="group.group"
            >
              <el-option
                v-for="link in group.items"
                :key="link.target"
                :label="link.label"
                :value="link.target"
              />
            </el-option-group>
          </el-select>
          <el-checkbox v-model="page.modelStatus"
            >显示渠道状态与对话入口</el-checkbox
          >
        </div>
        <textarea
          :key="page.id"
          ref="editor"
          v-model="page.body"
          aria-label="Markdown 正文"
          placeholder="用 Markdown 编写正文。选中文字再插入链接，可保留选中的文字。"
        />
      </section>
      <GuideReader
        v-else
        :key="selected"
        v-model:page-id="pageId"
        :guide="guide"
        :preview="preview"
      />
    </div>
  </main>
</template>
<style scoped>
.guide-workspace {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--text-color);
  container-type: inline-size;
}
.toolbar,
.line,
.contents {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.toolbar {
  padding: 12px 18px;
  border-bottom: 1px solid var(--border-color);
  background: var(--card-bg);
}
.toolbar .el-button {
  margin: 0;
}
.toolbar .el-input,
.toolbar .el-select,
.line .el-select {
  width: clamp(175px, 26cqw, 300px);
}
.panes {
  display: flex;
  flex: 1;
  min-height: 0;
}
aside {
  width: clamp(152px, 23cqw, 280px);
  padding: 16px 12px;
  box-sizing: border-box;
  background: var(--sidebar-bg);
  border-right: 1px solid var(--border-color);
  overflow: auto;
  font-size: 13px;
  color: var(--text-color-light);
}
.contents {
  justify-content: space-between;
  margin: 20px 8px 10px;
}
.chapter {
  display: block;
  font: inherit;
  font-size: 14px;
  background: transparent;
  color: var(--text-color);
  width: 100%;
  border: 0;
  padding: 10px 9px;
  text-align: left;
  border-radius: 7px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.chapter:hover,
.chapter[aria-current] {
  background: color-mix(in srgb, var(--primary-color) 10%, transparent);
  color: var(--primary-color);
}
.editor {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  flex: 1;
  min-width: 0;
  overflow: auto;
}
.line .el-input {
  flex: 1;
}
textarea {
  flex: 1;
  resize: none;
  min-height: 150px;
  padding: 16px;
  line-height: 1.75;
  font-size: 15px;
  background: var(--input-bg);
  color: var(--text-color);
  border: 1px solid var(--border-color);
  border-radius: 8px;
}
textarea:focus-visible {
  outline: 1px solid var(--primary-color);
}
</style>
