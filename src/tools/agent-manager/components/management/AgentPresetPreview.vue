<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import type { AgentBaseConfig } from "@/shared/agents/types";
import { CONTEXT_ANCHORS } from "@/shared/chat/anchors";
import { buildEffectiveParameters } from "@/shared/chat/parameter-config";
import { instructionSide } from "../../services/presetDifferences";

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
const approval = computed(() => {
  const config = tools.value;
  if (config?.approveAll) return "全部自动批准";
  if (config?.mode === "manual") return "手动批准";
  if (config?.defaultAutoApprove) return "新工具默认自动批准";
  const count = Object.entries(config?.toolToggles ?? {}).filter(
    ([id, enabled]) => enabled && config?.autoApproveTools?.[id]
  ).length;
  return count ? `${count} 个工具开启自动批准` : "按工具和方法设置";
});
const enabledPresets = computed(() => {
  const { presetGroups, presetMessages } = props.config;
  const disabled = new Set(
    presetGroups?.filter((g) => g.enabled === false).map((g) => g.id)
  );
  return (
    presetMessages?.filter(
      (m) => m.isEnabled !== false && !(m.groupId && disabled.has(m.groupId))
    ).length ?? 0
  );
});
const regexPresets = computed(() => {
  const presets = props.config.regexConfig?.presets;
  return Array.isArray(presets)
    ? presets.filter((p) => p?.enabled).map((p) => p.name)
    : [];
});
const parameters = computed(() =>
  buildEffectiveParameters(props.config.parameters ?? {})
);
const messages = computed(() =>
  props.config.presetMessages?.map((m, i) =>
    instructionSide(props.config, m, i)
  )
);
</script>

<template>
  <section class="preview">
    <template v-if="section === '角色指令'">
      <p v-if="config.presetSources?.length" class="caption">
        注入来源：{{
          config.presetSources.map((id) => sourceName(id) || id).join("、")
        }}
      </p>
      <article v-for="message in messages" :key="message.index">
        <strong>{{ message.index + 1 }}. {{ message.name }}</strong>
        <div class="caption">{{ message.caption }}</div>
        <p>{{ message.text }}</p>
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
      <p v-if="section === '概览'">{{ config.description }}</p>
      <dl>
        <dt>预设消息</dt>
        <dd>
          启用 {{ enabledPresets }} /
          {{ config.presetMessages?.length ?? 0 }} 条
        </dd>
        <dt>独立开局</dt>
        <dd>{{ config.greetings?.length ?? 0 }} 条</dd>
        <template v-if="regexPresets.length">
          <dt>启用的正则预设</dt>
          <dd>{{ regexPresets.join("、") }}</dd>
        </template>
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
          <dd>{{ approval }}</dd>
        </template>
        <dt>最大输出</dt>
        <dd>
          {{ parameters.maxCompletionTokens ?? parameters.maxTokens ?? "默认" }}
        </dd>
        <dt>温度</dt>
        <dd>{{ parameters.temperature ?? "默认" }}</dd>
        <dt>Top P</dt>
        <dd>{{ parameters.topP ?? "默认" }}</dd>
        <template v-if="parameters.reasoningEffort">
          <dt>推理等级</dt>
          <dd>{{ parameters.reasoningEffort }}</dd>
        </template>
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
