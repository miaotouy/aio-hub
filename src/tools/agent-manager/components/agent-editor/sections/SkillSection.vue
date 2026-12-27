<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, inject, onMounted, ref } from "vue";
import { invokeSkill } from "@/services/backend-skills-client";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  type ChatAgent,
} from "@/shared/agents/types";
import {
  SKILL_AGENT_TOOL_ID,
  type SkillCatalogEntry,
} from "@/shared/runtime/skills";
import { type AgentSkillAccess } from "@/shared/skills/agent-access";

const editForm = inject<ChatAgent>("agent-edit-form")!;
const catalog = ref<SkillCatalogEntry[]>([]);
const loading = ref(false);
const error = ref("");
const macro = "{{skill_list}}";
const settings = computed(() => editForm.toolCallConfig?.skillAccess);
editForm.toolCallConfig ??= structuredClone(DEFAULT_TOOL_CALL_CONFIG);
const config = computed(() => editForm.toolCallConfig!);
const options = computed(() => {
  const items = new Map(catalog.value.map((skill) => [skill.name, skill]));
  return [
    ...catalog.value.map((skill) => ({ id: skill.name, skill })),
    ...Object.keys(settings.value?.bindings ?? {})
      .filter((id) => !items.has(id))
      .map((id) => ({ id, skill: undefined })),
  ];
});
function access(): AgentSkillAccess {
  return (config.value.skillAccess ??= { bindings: {} });
}
function enableBinding(id: string, enabled: boolean) {
  const bindings = access().bindings;
  config.value.skillAccess!.bindings = {
    ...bindings,
    [id]: { autoApprove: false, ...bindings[id], enabled },
  };
}
function removeBinding(id: string) {
  delete access().bindings[id];
}
function isBound(id: string) {
  const bindings = settings.value?.bindings;
  return (
    !!bindings &&
    Object.prototype.hasOwnProperty.call(bindings, id) &&
    bindings[id]?.enabled === true
  );
}
function setFlag(
  flag: "autoInject" | "allowCreate" | "allowUpdate",
  value: boolean
) {
  access()[flag] = value;
}
async function refresh() {
  loading.value = true;
  error.value = "";
  try {
    catalog.value = await invokeSkill<SkillCatalogEntry[]>(
      "get_skill_agent_catalog"
    );
  } catch (cause) {
    error.value =
      cause instanceof Error ? cause.message : "读取技能目录失败，请重试";
  } finally {
    loading.value = false;
  }
}
onMounted(refresh);
</script>

<template>
  <div class="agent-section" data-setting-id="skillAccess">
    <div class="section-group">
      <div class="section-group-title">技能绑定</div>
      <div class="form-hint">
        选择此智能体可以使用的技能。在角色预设中放置
        <code>{{ macro }}</code> 可以指定技能目录的位置。
      </div>
      <el-alert
        v-if="
          !config.enabled ||
          !(
            config.toolToggles[SKILL_AGENT_TOOL_ID] ?? config.defaultToolEnabled
          )
        "
        type="info"
        :closable="false"
        title="启用 AIO 工具调用和技能工具后，绑定及权限设置即可生效。"
      />
      <el-alert v-if="settings?.reviewLegacy" type="warning" :closable="false">
        <template #title
          >请复核旧技能权限。原来随工具默认开放的技能需重新选择。</template
        >
        <el-button size="small" @click="access().reviewLegacy = false"
          >确认已复核</el-button
        >
      </el-alert>
      <el-form-item label="自动添加目录">
        <el-switch
          :model-value="settings?.autoInject !== false"
          @change="setFlag('autoInject', $event === true)"
        />
      </el-form-item>
      <div class="catalog-header" data-setting-id="skillAccess.read">
        <strong>可选技能</strong>
        <el-button size="small" :loading="loading" @click="refresh"
          >刷新</el-button
        >
      </div>
      <el-alert v-if="error" type="error" :closable="false" :title="error" />
      <div v-else-if="!options.length && !loading" class="form-hint">
        暂无已启用技能。可以在技能管理器中安装或启用。
      </div>
      <div v-for="{ id, skill } in options" :key="id" class="skill-row">
        <div class="skill-label">
          <strong>{{ id }}</strong>
          <span class="form-hint">{{
            skill?.description ?? "当前不可用"
          }}</span>
        </div>
        <el-switch
          :aria-label="`绑定 ${id}`"
          :model-value="isBound(id)"
          :disabled="!skill"
          @change="enableBinding(id, $event === true)"
        />
        <el-checkbox
          v-if="skill && isBound(id)"
          :model-value="settings?.bindings[id]?.autoApprove === true"
          @change="access().bindings[id].autoApprove = $event === true"
          >读取说明免审批</el-checkbox
        >
        <el-button v-if="!skill" size="small" text @click="removeBinding(id)"
          >移除</el-button
        >
      </div>
    </div>
    <div class="section-group">
      <div class="section-group-title">维护共享技能</div>
      <div class="form-hint">
        共享技能的改动会影响使用它的智能体。手动和规则自动模式下，每次创建或修改都需要你确认。
      </div>
      <el-form-item label="允许创建" data-setting-id="skillAccess.create">
        <el-switch
          :model-value="settings?.allowCreate === true"
          @change="setFlag('allowCreate', $event === true)"
        />
      </el-form-item>
      <el-form-item
        label="允许修改已绑定技能"
        data-setting-id="skillAccess.update"
      >
        <el-switch
          :model-value="settings?.allowUpdate === true"
          @change="setFlag('allowUpdate', $event === true)"
        />
      </el-form-item>
    </div>
  </div>
</template>

<style scoped>
.catalog-header,
.skill-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.catalog-header {
  justify-content: space-between;
}
.skill-row {
  padding: 8px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
  flex-wrap: wrap;
}
.skill-label {
  display: grid;
  gap: 2px;
  flex: 1 1 180px;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
