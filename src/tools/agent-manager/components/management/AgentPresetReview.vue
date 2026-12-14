<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import type { ChatAgent } from "@/shared/agents/types";
import type { PresetChange } from "../../services/presetDifferences";
import type {
  PresetSection,
  VersionedPreset,
} from "../../services/presetUpdates";
import AgentPresetDiffRow from "./AgentPresetDiffRow.vue";
const props = defineProps<{
  agent: ChatAgent;
  preset: VersionedPreset;
  busy: boolean;
  instructions: PresetChange[];
  greetings: PresetChange[];
  picked: number[];
  pending: boolean;
}>();
const sections = defineModel<PresetSection[]>({ required: true });
const keepReminder = defineModel<boolean>("keepReminder", { required: true });
const chosen = computed(() =>
  props.instructions.filter((_, i) => props.picked.includes(i))
);
const additions = computed(
  () => chosen.value.filter((r) => r.action === "添加").length
);
const groups = computed(() => [
  {
    id: "instructions" as const,
    title: "角色指令与注入来源",
    available: props.preset.presetMessages.length,
    rows: props.instructions.filter((r) => r.changes.length),
  },
  {
    id: "greetings" as const,
    title: "开局与默认选择",
    available: props.preset.greetings?.length,
    rows: props.greetings.filter((r) => r.changes.length),
  },
]);
</script>
<template>
  <div class="review">
    <div>
      为 <strong>{{ agent.displayName || agent.name }}</strong> 采用
      <strong
        >{{ preset.displayName || preset.name }} ·
        {{ preset.agentVersion }}</strong
      >
      的内容。
    </div>
    <template v-if="picked.length">
      <div>
        添加 {{ additions }} 条，替换
        {{ chosen.length - additions }}
        条。替换时沿用原指令的启停状态、分组和附件，保留其余指令与开局。
      </div>
      <section>
        <AgentPresetDiffRow
          v-for="row in chosen"
          :key="row.next?.index"
          :row="row"
          mode="selected"
        />
      </section>
    </template>
    <template v-else>
      <div>
        勾选后整组替换，包括自己添加和停用的条目。只想改几条？返回「角色指令」逐条勾选。
      </div>
      <el-checkbox-group
        v-model="sections"
        class="groups"
        aria-label="整组更新内容"
      >
        <section
          v-for="group in groups"
          :key="group.id"
          :class="{ selected: sections.includes(group.id) }"
        >
          <el-checkbox :value="group.id" :disabled="busy || !group.available">{{
            group.title
          }}</el-checkbox>
          <p v-if="!group.available">模板缺少此组，保留当前内容。</p>
          <template v-else>
            <p v-if="!group.rows.length">当前内容与模板一致。</p>
            <AgentPresetDiffRow
              v-for="(row, i) in group.rows"
              :key="i"
              :row="row"
              mode="group"
            />
            <p v-if="group.id === 'greetings'">
              已有回复的会话保留原开局，尚未回复的开局可能在下次打开时刷新。
            </p>
          </template>
        </section>
      </el-checkbox-group>
    </template>
    <div>
      <p v-if="preset.builtinSkillIds?.length">
        查阅手册需要启用向导技能，并允许文件工具读取手册目录。请在技能管理和工具设置中单独确认。
      </p>
      <p v-else-if="preset.id === 'aio-vcp-nova'">
        沿用当前 VCP 设置。启用日记召回后，召回的日记会发给所选模型。
      </p>
      <p v-else-if="preset.virtualTimeConfig">
        故事时间沿用当前角色的虚拟时间设置。
      </p>
      <p>保留模型与参数、资源、世界书、工具权限和聊天记录。</p>
      <el-checkbox v-if="pending" v-model="keepReminder" :disabled="busy"
        >保留本版提醒，稍后继续选</el-checkbox
      >
      <p v-else>
        保存后从 {{ preset.agentVersion }} 起跟随此模板，仍可回来补选。
      </p>
    </div>
  </div>
</template>
<style scoped>
.review,
.groups {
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
  padding: 6px 12px;
}
.selected {
  border-color: var(--primary-color);
}
p {
  color: var(--text-color-secondary);
  font-size: 13px;
  margin: 4px 0;
}
</style>
