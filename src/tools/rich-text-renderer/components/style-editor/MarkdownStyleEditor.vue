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
import { computed, ref, watch } from "vue";
import { ElMessageBox } from "element-plus";
import {
  Braces,
  ClipboardPaste,
  Copy,
  RotateCcw,
  Sun,
  Moon,
  PanelLeftClose,
  Check,
} from "lucide-vue-next";
import { useClipboard } from "@vueuse/core";
import { getBrowserClipboard } from "@/platform/browser";
import { customMessage } from "@/utils/customMessage";
import { useTheme } from "@/composables/useTheme";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import type { AssetOwner } from "@/appearance/session";
import type { AppearanceIR } from "@/appearance/compile";
import type {
  RendererVersion,
  RichTextRendererStyleOptions,
  MarkdownStyleOption,
} from "@/shared/rich-text/types";
import {
  elements,
  elementKeys,
  styleVariables,
  type MarkdownElement,
} from "../../utils/styleUtils";
import StyleItemEditor from "./StyleItemEditor.vue";
import MarkdownStylePreview from "./MarkdownStylePreview.vue";
import { samples } from "./samples";
import type { PreviewInfo } from "./previewStyle";
import { useLlmChatStore } from "@/tools/llm-chat/stores/llmChatStore";
import { getMessageText } from "@/shared/chat/content";

const props = withDefaults(
  defineProps<{
    modelValue?: RichTextRendererStyleOptions;
    loading?: boolean;
    followPageScroll?: boolean;
    scope?: "global" | "agent" | "user" | "tester" | "theme";
    caption?: string;
    agent?: AssetOwner;
    ir?: AppearanceIR;
    baseStyle?: RichTextRendererStyleOptions;
    version?: RendererVersion;
  }>(),
  { scope: "global" }
);
const emit = defineEmits<{
  "update:modelValue": [value: RichTextRendererStyleOptions];
  css: [];
}>();
const { settings } = useChatSettings();
const { isDark } = useTheme();
const dark = ref(isDark.value);
const narrow = ref(false);
const showPersonal = ref(true);
const role = ref<"user" | "assistant">(
  props.scope === "user" ? "user" : "assistant"
);
const active = ref<MarkdownElement>("paragraph");
const info = ref<PreviewInfo>({
  colors: {},
  pairs: {},
  sources: {},
  actual: {},
});
const sampleName = ref<keyof typeof samples | "自定义文本" | "当前会话">(
  "日常聊天"
);
const draft = ref("");
const editing = ref(false);
const messageId = ref("");
const chat = useLlmChatStore();
const messages = computed(() =>
  chat.currentActivePath
    .filter((m) => m.role === "assistant" || m.role === "user")
    .map((m) => ({
      id: m.id,
      role: m.role,
      body: getMessageText(m),
    }))
    .filter((m) => m.body.trim())
    .reverse()
);
const selectedMessage = computed(() =>
  messages.value.find((m) => m.id === messageId.value)
);
const sample = computed(() => {
  if (sampleName.value === "自定义文本") return draft.value;
  if (sampleName.value === "当前会话") return selectedMessage.value?.body ?? "";
  return samples[sampleName.value];
});
watch(sampleName, (name) => {
  editing.value = name === "自定义文本";
  if (name === "当前会话") messageId.value = "";
});
watch(messageId, () => {
  if (selectedMessage.value && !personal.value)
    role.value = selectedMessage.value.role === "user" ? "user" : "assistant";
});
const nav = ref<HTMLElement>();
watch(
  active,
  () => {
    const list = nav.value;
    const selected = list?.querySelector('[aria-pressed="true"]');
    if (!list || !selected) return;
    const box = list.getBoundingClientRect(),
      row = selected.getBoundingClientRect();
    if (row.top < box.top || row.bottom > box.bottom)
      list.scrollTop += row.top - box.top - box.height / 2;
  },
  { flush: "post" }
);
const personal = computed(
  () => props.scope === "user" || props.scope === "agent"
);
const base = computed(() =>
  personal.value ? settings.value.uiPreferences.markdownStyle : props.baseStyle
);
const inherited = computed(() =>
  base.value?.globalEnabled !== false ? base.value?.[active.value] : undefined
);
const title = computed(
  () =>
    props.caption ||
    {
      global: "全局消息样式",
      user: "我的消息",
      agent: "智能体回复",
      tester: "渲染测试",
      theme: "正文排版",
    }[props.scope]
);
const groups: { label: string; items: MarkdownElement[] }[] = [
  {
    label: "常用",
    items: [
      "paragraph",
      "strong",
      "h2",
      "h1",
      "h3",
      "blockquote",
      "quote",
      "inlineCode",
      "link",
    ],
  },
  { label: "结构", items: ["list", "table", "codeBlock", "alert"] },
  {
    label: "其他文字",
    items: ["em", "strikethrough", "h4", "h5", "h6"],
  },
];
const changed = computed(() =>
  elementKeys.filter((key) => props.modelValue?.[key])
);
function update(item?: MarkdownStyleOption) {
  const next = { ...props.modelValue };
  if (item) next[active.value] = item;
  else delete next[active.value];
  emit("update:modelValue", next);
}
const { copy } = useClipboard();
async function copyStyle(css = false) {
  try {
    const text = css
      ? ".chat-message-content {\n" +
        Object.entries(
          styleVariables({ ...props.modelValue, globalEnabled: true })
        )
          .map(([name, v]) => "  " + name + ": " + v + ";")
          .join("\n") +
        "\n}"
      : JSON.stringify(props.modelValue ?? {}, null, 2);
    await copy(text);
    customMessage.success(css ? "已复制 CSS" : "已复制样式配置");
  } catch {
    customMessage.error("复制失败，请检查剪贴板权限");
  }
}
async function replace(paste = false) {
  let value: RichTextRendererStyleOptions = {};
  if (paste) {
    try {
      value = JSON.parse(await getBrowserClipboard().readText());
      if (
        !value ||
        Array.isArray(value) ||
        typeof value !== "object" ||
        Object.entries(value).some(([k, v]) =>
          k === "globalEnabled"
            ? typeof v !== "boolean"
            : !elementKeys.includes(k as MarkdownElement) ||
              !v ||
              typeof v !== "object" ||
              Array.isArray(v)
        )
      )
        throw new Error();
    } catch {
      customMessage.error("请先复制 Markdown 样式配置（JSON）");
      return;
    }
  }
  const yes = await ElMessageBox.confirm(
    paste
      ? "用剪贴板中的配置覆盖当前排版？"
      : "清除「" + title.value + "」的全部排版设置？",
    paste ? "粘贴样式" : "重置排版",
    {
      lockScroll: false,
      confirmButtonText: paste ? "覆盖" : "重置",
      cancelButtonText: "取消",
      type: "warning",
    }
  ).then(
    () => true,
    () => false
  );
  if (yes) emit("update:modelValue", value);
}
</script>
<template>
  <div class="markdown-style-editor" :class="{ page: followPageScroll }">
    <el-skeleton v-if="loading" animated :rows="7" />
    <template v-else>
      <div class="bar">
        <el-switch
          size="small"
          aria-label="启用当前排版"
          :model-value="modelValue?.globalEnabled !== false"
          @change="
            (v: boolean | string | number) =>
              emit('update:modelValue', { ...modelValue, globalEnabled: !!v })
          "
        />
        <strong :title="title">{{ title }}</strong>
        <span v-if="changed.length" class="count">{{ changed.length }} 项</span>
        <div class="actions">
          <button
            type="button"
            title="复制样式配置"
            aria-label="复制样式配置"
            @click="copyStyle()"
          >
            <Copy />
          </button>
          <button
            type="button"
            title="粘贴样式配置"
            aria-label="粘贴样式配置"
            @click="replace(true)"
          >
            <ClipboardPaste />
          </button>
          <button
            type="button"
            title="重置排版"
            aria-label="重置排版"
            :disabled="!changed.length && modelValue?.globalEnabled !== false"
            @click="replace()"
          >
            <RotateCcw />
          </button>
          <button
            type="button"
            title="复制当前配置为 CSS"
            :disabled="!changed.length"
            @click="copyStyle(true)"
          >
            <Braces />复制 CSS
          </button>
          <button
            v-if="scope === 'theme' && (ir?.profile || ir?.base)"
            type="button"
            @click="emit('css')"
          >
            编辑 CSS
          </button>
        </div>
      </div>
      <div class="workspace">
        <nav ref="nav" aria-label="Markdown 元素">
          <section v-for="group in groups" :key="group.label">
            <small>{{ group.label }}</small>
            <button
              v-for="k in group.items"
              :key="k"
              type="button"
              :aria-pressed="active === k"
              @click="active = k"
            >
              {{ elements[k].label
              }}<Check v-if="modelValue?.[k]" aria-label="已修改" />
            </button>
          </section>
        </nav>
        <div class="canvas" :class="{ writing: editing }">
          <div class="tools">
            <select class="compact" v-model="active" aria-label="选择元素">
              <optgroup
                v-for="group in groups"
                :label="group.label"
                :key="group.label"
              >
                <option v-for="k in group.items" :value="k" :key="k">
                  {{ elements[k].label }}{{ modelValue?.[k] ? " · 已改" : "" }}
                </option>
              </optgroup>
            </select>
            <select v-model="sampleName" aria-label="预览样例">
              <option v-for="(_, name) in samples" :key="name">
                {{ name }}
              </option>
              <option>自定义文本</option>
              <option>当前会话</option>
            </select>
            <button
              v-if="sampleName === '自定义文本'"
              type="button"
              @click="editing = !editing"
            >
              {{ editing ? "收起" : "编辑" }}
            </button>
            <template v-if="!personal && scope !== 'tester'">
              <button
                type="button"
                :aria-pressed="role === 'assistant'"
                @click="role = 'assistant'"
              >
                助手
              </button>
              <button
                type="button"
                :aria-pressed="role === 'user'"
                @click="role = 'user'"
              >
                用户
              </button>
            </template>
            <span class="spacer" />
            <label v-if="scope === 'theme'" class="overlay-toggle">
              <input type="checkbox" v-model="showPersonal" />叠加个人设置
            </label>
            <button
              type="button"
              class="narrow-toggle"
              title="窄屏预览"
              aria-label="窄屏预览"
              :aria-pressed="narrow"
              @click="narrow = !narrow"
            >
              <PanelLeftClose />
            </button>
            <button
              type="button"
              :title="dark ? '预览浅色' : '预览深色'"
              aria-label="切换明暗"
              @click="dark = !dark"
            >
              <Sun v-if="dark" /><Moon v-else />
            </button>
            <textarea
              v-if="editing"
              v-model="draft"
              rows="3"
              placeholder="粘贴或输入 Markdown"
              aria-label="自定义预览文本"
            />
            <select
              v-if="sampleName === '当前会话'"
              v-model="messageId"
              class="messages"
              aria-label="选择会话消息"
            >
              <option value="">
                {{ messages.length ? "选择一条消息" : "当前会话暂无文字消息" }}
              </option>
              <option v-for="m of messages" :key="m.id" :value="m.id">
                {{ m.role === "user" ? "我" : "助手" }} ·
                {{ m.body.slice(0, 60) }}
              </option>
            </select>
          </div>
          <MarkdownStylePreview
            :sample="sample"
            :scope="scope"
            :options="modelValue"
            :agent="agent"
            :ir="ir"
            :version="version"
            :dark="dark"
            :narrow="narrow"
            :show-personal="showPersonal"
            :role="role"
            :element="active"
            @select="active = $event"
            @inspect="info = $event"
          />
          <div class="status">
            {{
              modelValue?.globalEnabled === false
                ? "当前排版已暂停"
                : "点击预览中的文字或段落编辑样式"
            }}
          </div>
        </div>
        <StyleItemEditor
          :key="active"
          :element="active"
          :value="modelValue?.[active]"
          :parent="inherited"
          :info="info"
          :personal="personal"
          @change="update"
        />
      </div>
    </template>
  </div>
</template>
<style scoped>
.markdown-style-editor {
  container: typeset / inline-size;
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  height: 100%;
  box-sizing: border-box;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  overflow: hidden;
  color: var(--text-color);
  background: var(--card-bg);
  font-size: 13px;
  line-height: 1.45;
}
.page {
  height: clamp(380px, 88vh - 305px, 720px);
}
.bar,
.actions,
.tools,
button {
  display: flex;
  align-items: center;
  gap: 6px;
}
.bar,
.tools {
  border-bottom: 1px solid var(--border-color);
  padding: 7px 10px;
  flex-wrap: wrap;
}
.bar {
  gap: 9px;
  padding-inline: 14px;
}
.bar strong {
  font-size: 14px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.count,
.status,
small {
  font-size: 12px;
  color: var(--text-color-secondary);
}
.actions,
.spacer {
  margin-left: auto;
}
.actions {
  gap: 2px;
}
button,
select {
  font: inherit;
  color: var(--text-color);
  border: none;
  background: none;
  padding: 6px 8px;
  cursor: pointer;
  border-radius: 6px;
  min-height: 28px;
}
select {
  background: var(--input-bg);
  border: 1px solid var(--border-color);
  padding: 3px;
}
option,
optgroup {
  background: var(--el-bg-color);
  color: var(--text-color);
}
button:hover:enabled {
  background: var(--hover-bg);
}
button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--primary-color) 14%, transparent);
  color: var(--primary-color);
  font-weight: 600;
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
button svg {
  width: 15px;
  height: 15px;
}
.workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 134px minmax(0, 1fr) clamp(282px, 30%, 350px);
}
nav,
.inspector {
  min-height: 0;
  overflow: auto;
}
nav {
  background: var(--sidebar-bg);
  padding: 10px 8px;
  border-right: 1px solid var(--border-color);
}
nav small {
  display: block;
  margin: 4px 8px;
}
nav section + section {
  margin-top: 12px;
}
nav button {
  width: 100%;
  justify-content: space-between;
}
nav button svg {
  color: var(--primary-color);
  width: 13px;
}
.inspector {
  border-left: 1px solid var(--border-color);
}
.canvas {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  min-height: 0;
  min-width: 0;
}
.tools {
  gap: 3px;
}
.tools textarea,
.messages {
  flex: 1 0 100%;
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
}
.tools textarea {
  border: 1px solid var(--border-color);
  background: var(--input-bg);
  color: var(--text-color);
  border-radius: 6px;
  padding: 6px;
  font: inherit;
  resize: vertical;
  max-height: 110px;
}
.overlay-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-inline: 6px;
  cursor: pointer;
  font-size: 12px;
  accent-color: var(--primary-color);
}
.status {
  padding: 7px 14px;
  border-top: 1px solid var(--border-color);
}
.compact {
  display: none;
}
@container typeset (max-width:808px) {
  nav {
    display: none;
  }
  .compact {
    display: block;
  }
  .workspace {
    grid-template-columns: minmax(0, 1fr) 270px;
  }
}
@container typeset (max-width:615px) {
  .workspace {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(180px, 50%) minmax(0, 1fr);
  }
  .tools textarea {
    height: 46px;
  }
  .writing .tools {
    padding: 4px;
  }
  .writing :deep(.proof .chat-root) {
    padding-block: 5px;
  }
  .writing :deep(.proof .paper) {
    padding-block: 6px;
  }
  .writing :deep(.proof .paper > header) {
    display: none;
  }
  .inspector {
    border-left: none;
    border-top: 1px solid var(--border-color);
  }
  .status,
  .count {
    display: none;
  }
  .bar {
    padding: 5px 8px;
    gap: 5px;
  }
  .bar strong {
    max-width: 40%;
  }
  button {
    padding: 5px;
  }
}
@container typeset (max-width: 410px) {
  .narrow-toggle {
    display: none;
  }
  .tools {
    padding: 4px;
    gap: 2px;
  }
  .tools button {
    padding-inline: 4px;
  }
  .tools select:not(.messages) {
    max-width: 25%;
  }
}
</style>
