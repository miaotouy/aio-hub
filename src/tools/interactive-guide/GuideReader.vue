<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  House,
  SquareArrowOutUpRight,
} from "lucide-vue-next";
import { useToolsStore } from "@/stores/tools";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { chatModels } from "@/composables/chatModels";
import { channelLocation } from "@/tools/channel-manager/navigation";
import { customMessage } from "@/utils/customMessage";
import { actions, renderPage, type Guide } from "./guide";

const props = defineProps<{
  guide: Guide;
  embedded?: boolean;
  preview?: boolean;
}>();
const emit = defineEmits<{ choose: [] }>();
const pageId = defineModel<string>("pageId", { default: "" });
const router = useRouter();
const tools = useToolsStore();
const { profiles, enabledProfiles } = useLlmProfiles();
const modelCount = computed(() => chatModels(enabledProfiles.value).length);
const status = computed(() =>
  !profiles.value.length
    ? "尚未添加模型渠道"
    : !enabledProfiles.value.length
      ? "渠道已停用，请启用一个渠道"
      : !modelCount.value
        ? "已添加渠道，待添加对话模型"
        : `${enabledProfiles.value.length} 个已启用渠道 · ${modelCount.value} 个可选对话模型`
);
const page = computed(
  () =>
    props.guide.pages.find((p) => p.id === pageId.value) ?? props.guide.pages[0]
);
const html = computed(() => renderPage(page.value.body).html);
const back = ref<string[]>([]);
const forward = ref<string[]>([]);
const scroller = ref<HTMLElement>();
let traversing = false;
watch(
  pageId,
  (_, old) => {
    if (!traversing) {
      back.value.push(old || props.guide.pages[0].id);
      forward.value = [];
    }
    traversing = false;
    scroller.value?.scrollTo(0, 0);
  },
  { flush: "sync" }
);
function traverse(from: string[], to: string[]) {
  const next = from.pop();
  if (!next || next === page.value.id) return;
  to.push(page.value.id);
  traversing = true;
  pageId.value = next;
}
function follow(event: MouseEvent) {
  const target = (event.target as Element).closest<HTMLElement>(
    "[data-guide-link]"
  )?.dataset.guideLink;
  if (target) activate(target);
}
function activate(target: string) {
  if (target.startsWith("#")) {
    const id = target.slice(1);
    if (props.guide.pages.some((p) => p.id === id)) pageId.value = id;
    else customMessage.warning("找不到目标页面，请检查链接");
    return;
  }
  const tool = tools.tools.find((t) => `tool:${t.path}` === target);
  const label = tool?.name ?? actions.find((a) => a.target === target)?.label;
  if (!label) return customMessage.warning("当前应用无法打开这个链接");
  if (props.preview) return customMessage.info(`预览：${label}`);
  if (tool) return void router.push(tool.path);
  if (target === "action:home") return void router.push("/");
  if (target === "action:chat") {
    if (props.embedded) emit("choose");
    else void router.push("/llm-chat");
    return;
  }
  void router.push(
    channelLocation("llm-service", {
      from: props.embedded ? "chat" : "guide",
      setup: target.slice(7),
    })
  );
}
</script>
<template>
  <section ref="scroller" class="guide-reader" :class="{ embedded }">
    <article>
      <header>
        <BookOpen :size="17" /><strong>{{ guide.title }}</strong>
        <el-button
          v-if="embedded"
          link
          title="在交互指南中阅读"
          aria-label="在交互指南中阅读"
          @click="
            router.push({
              path: '/interactive-guide',
              query: { page: page.id },
            })
          "
          ><SquareArrowOutUpRight :size="15"
        /></el-button>
        <nav aria-label="页面导航">
          <button
            title="后退"
            aria-label="后退"
            :disabled="!back.length"
            @click="traverse(back, forward)"
          >
            <ArrowLeft :size="17" />
          </button>
          <button
            title="前进"
            aria-label="前进"
            :disabled="!forward.length"
            @click="traverse(forward, back)"
          >
            <ArrowRight :size="17" />
          </button>
          <button
            title="指南首页"
            aria-label="指南首页"
            :disabled="page === guide.pages[0]"
            @click="pageId = guide.pages[0].id"
          >
            <House :size="16" />
          </button>
        </nav>
      </header>
      <h1>{{ page.title }}</h1>
      <div class="prose" @click="follow" v-html="html" />
      <footer v-if="page.modelStatus">
        <span role="status">{{ status }}</span>
        <el-button
          v-if="modelCount"
          type="primary"
          @click="activate('action:chat')"
          >{{ embedded ? "选择对话模型" : "打开对话" }}</el-button
        >
        <el-button
          v-else-if="profiles.length"
          type="primary"
          plain
          @click="activate('action:channels')"
          >管理渠道</el-button
        >
      </footer>
    </article>
  </section>
</template>
<style scoped>
.guide-reader {
  overflow: auto;
  flex: 1;
  min-width: 0;
  min-height: 0;
  container-type: inline-size;
  color: var(--text-color);
  font-size: 14px;
  line-height: 1.75;
  overflow-wrap: anywhere;
}
article {
  max-width: 720px;
  padding: clamp(18px, 5cqw, 52px);
  margin: 0 auto;
}
.embedded article {
  max-width: 620px;
  padding-top: clamp(6px, 2cqw, 24px);
}
header,
nav,
footer {
  display: flex;
  align-items: center;
  gap: 8px;
}
header {
  color: var(--primary-color);
  font-size: 13px;
}
header svg,
nav {
  flex: none;
}
nav {
  margin-left: auto;
  gap: 3px;
}
nav button {
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 6px;
  width: 29px;
  height: 29px;
  background: transparent;
  color: var(--text-color);
  cursor: pointer;
}
nav button:disabled {
  opacity: 0.35;
  cursor: default;
}
h1 {
  font-size: clamp(20px, 4cqw, 26px);
  line-height: 1.35;
  margin: 16px 0 10px;
}
.prose :deep(p) {
  margin: 10px 0;
}
.prose :deep(ol),
.prose :deep(ul) {
  padding-left: 1.5em;
}
.prose :deep(li) {
  margin: 6px 0;
}
.prose :deep(button) {
  cursor: pointer;
  border: 0;
  background: none;
  padding: 0;
  font: inherit;
  color: var(--primary-color);
  text-decoration: underline;
  text-underline-offset: 3px;
  overflow-wrap: anywhere;
}
.prose :deep(ul:has(> li > button:only-child)) {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
  gap: 10px;
  list-style: none;
  padding: 0;
  margin: 20px 0;
}
.prose :deep(ul > li:has(> button:only-child)) {
  margin: 0;
}
.prose :deep(ul > li > button:only-child) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  text-align: left;
  gap: 10px;
  width: 100%;
  height: 100%;
  color: var(--text-color);
  background: var(--card-bg);
  border: 1px solid var(--border-color);
  padding: 12px 15px;
  border-radius: 9px;
  text-decoration: none;
  font-weight: 500;
}
.prose :deep(ul > li > button:only-child::after) {
  content: "→";
  color: var(--primary-color);
}
.prose :deep(button:hover),
nav button:enabled:hover {
  color: var(--primary-color);
}
.prose :deep(ul > li > button:only-child:hover),
nav button:enabled:hover {
  background: color-mix(in srgb, var(--primary-color) 9%, transparent);
  border-color: var(--primary-color);
}
.prose :deep(pre),
.prose :deep(table) {
  display: block;
  overflow: auto;
}
.prose :deep(td),
.prose :deep(th) {
  border: 1px solid var(--border-color);
  padding: 4px 8px;
}
footer {
  margin-top: 22px;
  padding-top: 14px;
  border-top: 1px solid var(--border-color);
  justify-content: space-between;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--text-color-light);
}
</style>
