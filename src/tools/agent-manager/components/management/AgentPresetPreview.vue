<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import type { AgentBaseConfig } from "@/shared/agents/types";
import { CONTEXT_ANCHORS } from "@/shared/chat/anchors";
import { presetMessageText } from "@/shared/chat/preset-content";
import { presetToolConditions } from "@/shared/chat/tool-delivery";
import type { ChatMessageNode } from "@/shared/chat/types/message";

const props = defineProps<{ config: AgentBaseConfig; section: string }>();
const roles: Record<string, string> = {
  assistant: "助手",
  user: "用户",
  system: "系统",
  tool: "工具",
};
const sourceName = (id?: string) =>
  CONTEXT_ANCHORS.find((a) => a.id === id)?.name;
const tools = computed(() => props.config.toolCallConfig);
const enabledTools = computed(
  () => Object.values(tools.value?.toolToggles ?? {}).filter(Boolean).length
);
function messageInfo(message: ChatMessageNode) {
  const group = props.config.presetGroups?.find(
    (g) => g.id === message.groupId
  );
  const injection = message.injectionStrategy;
  const anchor = sourceName(injection?.anchorTarget);
  return [
    group?.name,
    message.isEnabled === false || group?.enabled === false ? "已停用" : "",
    roles[message.role],
    sourceName(message.type) !== message.name && sourceName(message.type),
    anchor && `${anchor}${injection?.anchorPosition === "after" ? "后" : "前"}`,
    message.toolCondition && presetToolConditions[message.toolCondition],
    message.modelMatch?.enabled && "按模型启用",
    message.roleSwitchMatch?.enabled && "按模型切换角色",
  ]
    .filter(Boolean)
    .join(" · ");
}
</script>

<template>
  <section class="preview">
    <template v-if="section === '角色指令'">
      <p v-if="config.presetSources?.length" class="caption">
        注入来源：{{
          config.presetSources.map((id) => sourceName(id) || id).join("、")
        }}
      </p>
      <article v-for="(message, i) in config.presetMessages" :key="message.id">
        <strong
          >{{ i + 1 }}.
          {{
            message.name || sourceName(message.type) || roles[message.role]
          }}</strong
        >
        <div class="caption">{{ messageInfo(message) }}</div>
        <p>{{ presetMessageText(message) }}</p>
      </article>
      <p v-if="!config.presetMessages?.length" class="caption">暂无预设消息</p>
    </template>
    <template v-else-if="section === '开局'">
      <article v-for="(g, i) in config.greetings" :key="g.id">
        <strong>{{ g.name || `开局 ${i + 1}` }}</strong>
        <div class="caption">
          {{ roles[g.role]
          }}{{ g.id === config.defaultGreetingId ? " · 默认开局" : "" }}
        </div>
        <p>{{ g.content }}</p>
      </article>
      <p v-if="!config.greetings?.length" class="caption">暂无独立开局</p>
    </template>
    <template v-else>
      <p>{{ config.description }}</p>
      <dl>
        <dt>预设消息</dt>
        <dd>{{ config.presetMessages?.length ?? 0 }} 条</dd>
        <dt>独立开局</dt>
        <dd>{{ config.greetings?.length ?? 0 }} 条</dd>
        <dt>工具调用</dt>
        <dd>
          {{
            !tools?.enabled
              ? "关闭"
              : tools.defaultToolEnabled
                ? "默认启用新工具"
                : `已指定 ${enabledTools} 个工具`
          }}
        </dd>
        <template v-if="tools?.enabled">
          <dt>审批</dt>
          <dd>
            {{
              tools.approveAll
                ? "全部自动批准"
                : tools.mode === "manual"
                  ? "手动批准"
                  : "按工具和方法设置"
            }}
          </dd>
        </template>
        <dt>最大输出</dt>
        <dd>{{ config.parameters?.maxTokens ?? "默认" }}</dd>
        <dt>温度</dt>
        <dd>{{ config.parameters?.temperature ?? "默认" }}</dd>
        <dt>Top P</dt>
        <dd>{{ config.parameters?.topP ?? "默认" }}</dd>
      </dl>
    </template>
  </section>
</template>

<style scoped>
.preview {
  font-size: 14px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
article + article {
  border-top: 1px solid var(--border-color);
  margin-top: 16px;
  padding-top: 14px;
}
p {
  white-space: pre-wrap;
  margin: 6px 0;
}
p:empty {
  display: none;
}
.caption,
dt {
  color: var(--text-color-secondary);
  font-size: 13px;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  margin: 12px 0 0;
  gap: 4px 16px;
}
dd {
  margin: 0;
  text-align: right;
}
</style>
