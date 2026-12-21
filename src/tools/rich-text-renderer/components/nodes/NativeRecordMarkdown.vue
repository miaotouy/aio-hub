<script setup lang="ts">
import { computed, inject } from "vue";
import MarkdownIt from "markdown-it";
import { handleExternalLinkClick } from "../../utils/externalLinks";
import {
  enableMessageFileLinks,
  isResourceMedia,
  messageResourcesKey,
  prepareResourceHtml,
  vResourceMedia,
  type MessageResources,
} from "../../utils/messageResources";

const props = defineProps<{
  text: string;
  resources?: MessageResources;
  resolveAsset?: (source: string) => string;
}>();
const inherited = inject(messageResourcesKey, undefined);
const resources = computed(() => props.resources ?? inherited);
// Keep record arguments in Markdown's text grammar, including HTML fences.
const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true });
enableMessageFileLinks(markdown);
// Bare attachment references in prose use the same scoped opener as links.
// Markdown already distinguishes prose from code and link destinations here.
markdown.core.ruler.after("linkify", "record_attachments", (state) => {
  if (!resources.value) return;
  for (const block of state.tokens) {
    if (!block.children || !block.content.includes("【file::")) continue;
    let withinLink = false;
    block.children = block.children.flatMap((token) => {
      if (token.type === "link_open") withinLink = true;
      if (token.type === "link_close") withinLink = false;
      if (
        withinLink ||
        token.type !== "text" ||
        !token.content.includes("【file::")
      )
        return [token];
      const nodes = [];
      let start = 0;
      const text = (content: string) => {
        const node = new state.Token("text", "", 0);
        node.content = content;
        return node;
      };
      for (const match of token.content.matchAll(
        /(?:file:\/\/)?【file::[\w-]+】/g
      )) {
        nodes.push(text(token.content.slice(start, match.index)));
        const link = new state.Token("link_open", "a", 1);
        link.attrSet("href", match[0]);
        nodes.push(
          link,
          text(match[0]),
          new state.Token("link_close", "a", -1)
        );
        start = match.index + match[0].length;
      }
      nodes.push(text(token.content.slice(start)));
      return nodes;
    });
  }
});
const image = markdown.renderer.rules.image!;
markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  const src = token.attrGet("src");
  if (src && props.resolveAsset && !isResourceMedia(src)) {
    const resolved = props.resolveAsset(src);
    if (markdown.validateLink(resolved)) token.attrSet("src", resolved);
  }
  return image(tokens, index, options, env, renderer);
};
const html = computed(() =>
  prepareResourceHtml(markdown.render(props.text), resources.value)
);
</script>

<template>
  <div
    class="record-markdown"
    v-resource-media="resources"
    @click="handleExternalLinkClick($event, resources)"
    @auxclick="handleExternalLinkClick($event, resources)"
    v-html="html"
  />
</template>

<style scoped>
.record-markdown {
  display: flow-root;
  min-width: 0;
  overflow-wrap: anywhere;
}
.record-markdown :deep(:first-child) {
  margin-block-start: 0;
}
.record-markdown :deep(:last-child) {
  margin-block-end: 0;
}
.record-markdown :deep(pre) {
  white-space: pre-wrap;
}
.record-markdown :deep(img) {
  max-width: 100%;
  height: auto;
}
.record-markdown :deep(table) {
  display: block;
  overflow-x: auto;
}
</style>
