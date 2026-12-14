<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import type { AgentBaseConfig, ChatAgent } from "@/shared/agents/types";
import { CONTEXT_ANCHORS } from "@/shared/chat/anchors";
import { presetMessageText } from "@/shared/chat/preset-content";
import type {
  PresetSection,
  VersionedPreset,
} from "../../services/presetUpdates";

defineProps<{ agent: ChatAgent; preset: VersionedPreset; busy: boolean }>();
const sections = defineModel<PresetSection[]>({ required: true });
const sourceName = (id?: string) =>
  CONTEXT_ANCHORS.find((a) => a.id === id)?.name;
function excerpt(text: string) {
  const line = text.trim().split("\n")[0];
  return line.length > 24 ? `${line.slice(0, 24)}…` : line;
}
function instructions(config: AgentBaseConfig) {
  const messages = config.presetMessages ?? [];
  const names = messages.map(
    (m, i) =>
      m.name ||
      sourceName(m.type) ||
      excerpt(presetMessageText(m)) ||
      `指令 ${i + 1}`
  );
  return [
    names.length ? `${names.length} 条：${names.join("、")}` : "暂无指令",
    config.presetGroups?.length &&
      `分组：${config.presetGroups.map((g) => g.name).join("、")}`,
    config.presetSources?.length &&
      `注入来源：${config.presetSources.map((id) => sourceName(id) || "自定义来源").join("、")}`,
    config.displayPresetCount &&
      `在聊天中显示 ${config.displayPresetCount} 条预设消息`,
  ]
    .filter(Boolean)
    .join("\n");
}
function greetings(config: AgentBaseConfig) {
  const list = config.greetings ?? [];
  const active = list.find((g) => g.id === config.defaultGreetingId) ?? list[0];
  return (
    list
      .map(
        (g, i) =>
          (g.name || excerpt(g.content) || `开局 ${i + 1}`) +
          (g === active ? "（默认）" : "")
      )
      .join("、") || "暂无独立开局"
  );
}
</script>

<template>
  <div class="review">
    <div>
      为 <strong>{{ agent.displayName || agent.name }}</strong> 选用
      <strong
        >{{ preset.displayName || preset.name }} ·
        {{ preset.agentVersion }}</strong
      >
      的内容。
      <div>
        勾选后会整组替换，包括自己添加和停用的条目。想保留两份，请返回对照并选「另建新版」。
      </div>
    </div>
    <el-checkbox-group
      v-model="sections"
      :disabled="busy"
      aria-label="更新内容"
    >
      <section :class="{ selected: sections.includes('instructions') }">
        <el-checkbox
          value="instructions"
          :disabled="!preset.presetMessages.length"
          >角色指令与注入来源</el-checkbox
        >
        <template v-if="preset.presetMessages.length">
          <div class="columns">
            <div><span>当前内容</span>{{ instructions(agent) }}</div>
            <div><span>替换为</span>{{ instructions(preset) }}</div>
          </div>
          <p v-if="preset.builtinSkillIds?.length">
            查阅手册需要启用向导技能，并允许文件工具读取手册目录。请在技能管理和工具设置中单独确认。
          </p>
          <p v-else-if="preset.id === 'aio-vcp-nova'">
            沿用当前 VCP 设置。启用日记召回后，召回的日记会发给所选模型。
          </p>
          <p v-else-if="preset.virtualTimeConfig">
            故事时间沿用当前角色的虚拟时间设置。
          </p>
        </template>
        <p v-else>模板没有角色指令，保留当前指令。</p>
      </section>
      <section :class="{ selected: sections.includes('greetings') }">
        <el-checkbox value="greetings" :disabled="!preset.greetings?.length"
          >开局与默认选择</el-checkbox
        >
        <template v-if="preset.greetings?.length">
          <div class="columns">
            <div><span>当前内容</span>{{ greetings(agent) }}</div>
            <div><span>替换为</span>{{ greetings(preset) }}</div>
          </div>
          <p>已有回复的会话保留原开局，尚未回复的开局可能在下次打开时刷新。</p>
        </template>
        <p v-else>模板没有独立开局，保留当前开局。</p>
      </section>
    </el-checkbox-group>
    <div>
      保留未勾选的内容、模型与参数、资源、世界书、工具权限和聊天记录。<br />保存后从
      {{
        preset.agentVersion
      }}
      起跟随此模板。只选一组也会清除此版提醒，另一组可随时回来更新。
    </div>
  </div>
</template>

<style scoped>
.review,
.el-checkbox-group {
  display: grid;
  gap: 12px;
  font-size: 14px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
section {
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--card-bg);
  padding: 8px 16px 14px;
}
.selected {
  border-color: var(--primary-color);
}
.columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 24px;
  white-space: pre-line;
}
span,
p {
  display: block;
  color: var(--text-color-secondary);
  font-size: 13px;
  margin: 6px 0 0;
}
@media (max-width: 650px) {
  .columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
