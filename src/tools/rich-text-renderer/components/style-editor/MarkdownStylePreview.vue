<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch, nextTick, onScopeDispose } from "vue";
import { useMutationObserver, useResizeObserver } from "@vueuse/core";
import { messageStyle } from "@/tools/llm-chat/utils/messageStyle";
import { readElement, splitDual, type PreviewInfo } from "./previewStyle";
import { usePreviewAgent } from "@/appearance/usePreviewAgent";
import ChatWallpaper from "@/appearance/ChatWallpaper.vue";
import { useTheme } from "@/composables/useTheme";
import { provideAppearance, type AssetOwner } from "@/appearance/session";
import {
  agentBook,
  compileAppearance,
  emptyBook,
  type AppearanceIR,
} from "@/appearance/compile";
import { builtinProfiles } from "@/appearance/presets";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import { useUserProfileStore } from "@/tools/llm-chat/stores/userProfileStore";
import {
  RendererVersion,
  type RichTextRendererStyleOptions,
} from "@/shared/rich-text/types";
import {
  styleVariables,
  elements,
  variableName,
  type MarkdownElement,
} from "../../utils/styleUtils";
import RichTextRenderer from "../../RichTextRenderer.vue";

const props = defineProps<{
  scope: "agent" | "user" | "global" | "theme" | "tester";
  options?: RichTextRendererStyleOptions;
  agent?: AssetOwner;
  ir?: AppearanceIR;
  version?: RendererVersion;
  role: "assistant" | "user";
  dark: boolean;
  narrow: boolean;
  showPersonal: boolean;
  element: MarkdownElement;
  sample: string;
}>();
const emit = defineEmits<{
  select: [key: MarkdownElement];
  inspect: [values: PreviewInfo];
}>();
const { settings } = useChatSettings();
const profiles = useUserProfileStore();
const ui = computed(() => settings.value.uiPreferences);
const { isDark } = useTheme();
const appearance = computed(
  () =>
    props.ir ??
    compileAppearance(
      props.scope === "tester"
        ? emptyBook()
        : (ui.value.chatAppearance ?? emptyBook()),
      builtinProfiles,
      props.agent ? agentBook(props.agent) : undefined
    )
);
const { attrs, wallpaper } = provideAppearance({
  ir: appearance,
  agent: () => props.agent,
  activity: () => "idle",
  dark: () => props.dark,
  detached: false,
});
const activeAgent = usePreviewAgent(() => props.agent);
const previewAgent = computed(() =>
  props.scope === "theme" && props.showPersonal
    ? activeAgent.value
    : props.agent
);
const profile = computed(() =>
  props.scope === "theme" && props.showPersonal && props.role === "user"
    ? profiles.getEffectiveProfile(previewAgent.value?.userProfileId)
    : undefined
);
const options = computed(() => {
  if (props.scope === "tester" || props.scope === "global")
    return props.options;
  if (props.scope === "theme" && !props.showPersonal) return undefined;
  return messageStyle(
    ui.value.markdownStyle,
    props.scope === "theme"
      ? previewAgent.value?.richTextStyleOptions
      : props.options,
    profile.value
  );
});
function sourceInfo(): PreviewInfo {
  const { base, profile: scheme } = appearance.value;
  const info: PreviewInfo = { colors: {}, pairs: {}, sources: {}, actual: {} };
  const layers: [string, RichTextRendererStyleOptions | undefined][] = [];
  if (base) layers.push([base.name, base.markdownStyle]);
  if (scheme) {
    layers.push(["角色方案 · " + scheme.name, scheme.markdownStyle]);
    if (base)
      layers.push([
        "角色覆盖 · " + base.name,
        scheme.byPreset?.[base.id]?.markdownStyle,
      ]);
  }
  const theme = props.scope === "theme";
  const user = theme
    ? profile.value?.richTextStyleBehavior === "custom"
    : props.scope === "user";
  const personal = theme
    ? user
      ? profile.value?.richTextStyleOptions
      : previewAgent.value?.richTextStyleOptions
    : props.options;
  const agentName = previewAgent.value?.displayName || previewAgent.value?.name;
  if (theme && props.showPersonal && props.role === "user")
    info.behavior = user
      ? "自定义 · " + profile.value?.name
      : "跟随智能体" + (agentName ? " · " + agentName : "");
  const overrides = styleVariables(personal);
  const merged = styleVariables(options.value);
  for (const [label, layer] of layers) {
    const vars = styleVariables(layer);
    for (const field of elements[props.element].fields) {
      const value = vars[variableName(props.element, field)];
      if (value) info.sources[field] = label + " · " + value;
    }
  }
  for (const field of elements[props.element].fields) {
    const name = variableName(props.element, field);
    if (!merged[name]) continue;
    const label =
      props.scope === "tester"
        ? "渲染测试"
        : props.scope === "global" || !overrides[name]
          ? "全局消息样式"
          : user
            ? "用户档案"
            : agentName || "智能体";
    info.sources[field] = label + " · " + merged[name];
  }
  return info;
}
const version = computed(() => props.version ?? ui.value.rendererVersion);
const selectors: Record<MarkdownElement, string> = {
  paragraph: "p",
  strong: "strong",
  em: "em",
  quote: ".markdown-quote",
  strikethrough: "del,s",
  link: "a",
  inlineCode: "code:not(pre code)",
  blockquote: "blockquote",
  list: "ul,ol",
  alert: ".markdown-alert",
  table: "table",
  codeBlock: ".markdown-code-block,pre",
  h1: "h1",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h6",
};
const viewport = ref<HTMLElement>();
const swatch = ref<HTMLElement>();
const content = ref<HTMLElement>();
let selected: Element | undefined;
let frame = 0;
function inspect() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    const el = swatch.value,
      view = content.value;
    if (!el || !view) return;
    const info = sourceInfo();
    const target =
      selected &&
      view.contains(selected) &&
      selected.matches(selectors[props.element])
        ? selected
        : view.querySelector(selectors[props.element]);
    if (target) readElement(target, props.element, info);
    // 在预览作用域中求值，保留两端各自的 CSS 表达式。
    const color = (value: string, scheme: string) => {
      el.style.colorScheme = scheme;
      el.style.backgroundColor = value;
      return getComputedStyle(el).backgroundColor;
    };
    for (const field of [
      "color",
      "markerColor",
      "backgroundColor",
      "borderColor",
      "hoverColor",
      "headerBackground",
    ] as const) {
      const raw = props.options?.[props.element]?.[field];
      if (!raw || !CSS.supports("color", raw)) continue;
      info.colors[field] = color(raw, props.dark ? "dark" : "light");
      const pair = splitDual(raw);
      if (pair)
        info.pairs[field] = pair.map((v, i) => color(v, i ? "dark" : "light"));
    }
    emit("inspect", info);
  });
}
watch(
  [
    content,
    () => previewAgent.value?.name,
    () => previewAgent.value?.richTextStyleOptions?.[props.element],
    () => previewAgent.value?.displayName,
    wallpaper,
    () => appearance.value.markdownVariables,
    () => appearance.value.styles,
    () => appearance.value.variables,
    () => appearance.value.base?.name,
    () => appearance.value.profile?.name,
    options,
    () => profile.value?.richTextStyleBehavior,
    () => profile.value?.name,
    isDark,
    () => [
      props.element,
      props.options?.[props.element],
      props.role,
      props.dark,
      props.showPersonal,
      props.narrow,
      props.sample,
    ],
  ],
  inspect,
  { deep: true, flush: "post" }
);
useMutationObserver(content, inspect, {
  childList: true,
  subtree: true,
  attributes: true,
  characterData: true,
});
useResizeObserver(content, inspect);
onScopeDispose(() => cancelAnimationFrame(frame));
function pick(event: MouseEvent) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const keys = Object.keys(selectors) as MarkdownElement[];
  selected = target.closest("p") ?? undefined;
  inspect();
  // 嵌套引用优先选外框，行内强调优先选文字。
  for (const key of keys) {
    if (key === "paragraph") continue;
    const match = target.closest(selectors[key]);
    if (match) {
      selected = match;
      emit("select", key);
      return;
    }
  }
  if (target.closest("p")) emit("select", "paragraph");
}
watch(
  () => props.element,
  async (key) => {
    await nextTick();
    const view = viewport.value;
    const el =
      selected?.isConnected && selected.matches(selectors[key])
        ? selected
        : view?.querySelector(selectors[key]);
    if (!view || !el) return;
    const rect = el.getBoundingClientRect(),
      bounds = view.getBoundingClientRect();
    if (rect.top < bounds.top + 8 || rect.bottom > bounds.bottom - 8)
      view.scrollTop += rect.top - bounds.top - 32;
  }
);
watch(
  () => props.sample,
  () => {
    selected = undefined;
    if (viewport.value) viewport.value.scrollTop = 0;
  }
);
const unsupported = computed(
  () =>
    (props.element === "quote" &&
      version.value !== RendererVersion.V2_CUSTOM_PARSER) ||
    (props.element === "alert" &&
      version.value === RendererVersion.PURE_MARKDOWN_IT)
);
</script>
<template>
  <div
    class="proof"
    :data-proof-wallpaper="wallpaper.kind"
    @transitionend="inspect"
    :class="{ alternate: dark !== isDark }"
    :style="{ colorScheme: dark ? 'dark' : 'light' }"
  >
    <ChatWallpaper v-if="scope !== 'tester'" host="preview" />
    <div ref="viewport" class="proof-scroll chat-root" v-bind="attrs">
      <div class="chat-shell">
        <div class="chat-workspace">
          <article
            class="chat-message-row"
            :class="{ narrow }"
            :data-role="role"
            :data-actor-role="role"
          >
            <div class="paper chat-message-surface">
              <header>
                <b class="chat-message-name">{{
                  role === "user"
                    ? "我"
                    : previewAgent?.displayName || previewAgent?.name || "白昼"
                }}</b
                ><span>07:12</span>
              </header>
              <div
                class="chat-message-content"
                :style="
                  scope === 'tester'
                    ? undefined
                    : {
                        fontSize: ui.fontSize + 'px',
                        letterSpacing: ui.letterSpacing + 'px',
                        lineHeight: ui.lineHeight,
                      }
                "
                @click.prevent.stop.capture="pick"
                @auxclick.prevent.stop.capture
              >
                <span ref="swatch" hidden aria-hidden="true"></span>
                <div
                  ref="content"
                  class="chat-message-text chat-message-original"
                  @mouseover="element === 'link' && inspect()"
                  @mouseleave="element === 'link' && inspect()"
                >
                  <RichTextRenderer
                    v-if="sample.trim()"
                    :content="sample"
                    :version="version"
                    :style-options="options"
                    :enable-animation="false"
                  />
                </div>
              </div>
            </div>
          </article>
        </div>
      </div>
    </div>
    <div v-if="unsupported" class="notice">
      切换至 V2 渲染器可预览此元素的独立样式。
    </div>
  </div>
</template>
<style scoped>
.proof {
  min-height: 0;
  min-width: 0;
  position: relative;
  isolation: isolate;
  overflow: hidden;
  background: rgb(var(--bg-color-rgb));
}
.proof-scroll {
  position: absolute;
  inset: 0;
  overflow: auto;
  scrollbar-gutter: stable both-edges;
}
.proof :deep(.preview-local) {
  inset: 0;
  border-radius: 0;
}
.proof.alternate {
  --paper: light-dark(#f1f5fa, #1b2430);
  --chat-wallpaper-base: var(--paper);
  --text-color: light-dark(#273443, #e8edf4);
  --text-color-light: color-mix(in srgb, var(--text-color) 68%, var(--paper));
  --card-bg: color-mix(
    in srgb,
    var(--paper) calc(var(--card-opacity, 1) * 100%),
    transparent
  );
  --border-color: color-mix(in srgb, var(--text-color) 16%, transparent);
  --hover-bg: color-mix(in srgb, var(--text-color) 7%, transparent);
  background: var(--paper);
}
.chat-shell {
  min-height: 100%;
  background: var(--chat-main-bg, transparent);
  padding: 16px 4px;
  box-sizing: border-box;
}
.chat-message-row {
  margin: auto;
  min-width: 0;
  max-width: 680px;
}
.chat-message-row.narrow {
  max-width: 330px;
}
.paper {
  color: var(--text-color);
  background: var(--chat-message-bg, var(--card-bg));
  backdrop-filter: blur(var(--chat-message-bg-blur, var(--ui-blur)));
  border: 1px solid var(--chat-message-border-color, var(--border-color));
  border-radius: var(--chat-message-radius, 12px);
  padding: var(--chat-message-padding, 18px);
  min-width: 0;
  overflow-wrap: anywhere;
}
header {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 14px;
  font-size: 14px;
  color: var(--primary-color);
}
header span {
  font-size: 11px;
  color: var(--text-color-light);
}
.chat-message-content :deep(.rich-text-renderer) {
  font-size: inherit;
  line-height: inherit;
  letter-spacing: inherit;
}
.chat-message-content
  :deep(
    :is(
      p,
      blockquote,
      table,
      li,
      h1,
      h2,
      h3,
      h4,
      h5,
      h6,
      .markdown-alert,
      .markdown-code-block
    )
  ) {
  cursor: pointer;
}
.chat-message-content
  :deep(
    :is(
      p,
      blockquote,
      table,
      li,
      h1,
      h2,
      h3,
      h4,
      h5,
      h6,
      .markdown-alert,
      .markdown-code-block
    ):hover
  ) {
  outline: 1px dashed color-mix(in srgb, var(--primary-color) 60%, transparent);
  outline-offset: 2px;
}
.notice {
  position: absolute;
  inset: auto 0 0;
  background: var(--floating-card-bg);
  color: var(--text-color);
  font-size: 12px;
  padding: 8px;
}
</style>
