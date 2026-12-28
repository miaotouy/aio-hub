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
import { useAgentEditorNavigation } from "../navigation";

const editForm = inject<ChatAgent>("agent-edit-form")!;
const { navigateTo } = useAgentEditorNavigation();
const catalog = ref<SkillCatalogEntry[]>([]);
const loading = ref(false);
const error = ref("");
const macro = "{{skill_list}}";
const settings = computed(() => editForm.toolCallConfig?.skillAccess);
const config = computed(
  () => editForm.toolCallConfig ?? DEFAULT_TOOL_CALL_CONFIG
);
const skillToolEnabled = computed(
  () =>
    config.value.toolToggles?.[SKILL_AGENT_TOOL_ID] ??
    config.value.defaultToolEnabled
);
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
  editForm.toolCallConfig ??= structuredClone(DEFAULT_TOOL_CALL_CONFIG);
  return (editForm.toolCallConfig.skillAccess ??= { bindings: {} });
}
function enableBinding(id: string, enabled: boolean) {
  const current = access();
  current.bindings = {
    ...current.bindings,
    [id]: { autoApprove: false, ...current.bindings[id], enabled },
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
      <div class="section-header">
        <h2 class="section-group-title">技能</h2>
        <el-switch
          active-text="自动添加目录"
          aria-label="自动添加目录"
          :model-value="settings?.autoInject !== false"
          @change="setFlag('autoInject', $event === true)"
        />
      </div>
      <div class="form-hint">
        在角色预设中放置
        <code>{{ macro }}</code> 可以指定技能目录的位置。
      </div>
      <div
        v-if="!config.enabled || !skillToolEnabled"
        class="skill-prerequisites"
        role="status"
      >
        <span>绑定和权限生效前，请启用</span>
        <el-button
          v-if="!config.enabled"
          link
          type="primary"
          @click="
            navigateTo({
              sectionId: 'abilities.tools',
              settingId: 'toolCalling.enabled',
            })
          "
          >AIO 工具调用</el-button
        >
        <el-button
          v-if="!skillToolEnabled"
          link
          type="primary"
          @click="
            navigateTo({
              sectionId: 'abilities.tools',
              settingId: 'tool.' + SKILL_AGENT_TOOL_ID,
            })
          "
          >技能工具</el-button
        >
      </div>
      <el-alert v-if="settings?.reviewLegacy" type="warning" :closable="false">
        <template #title
          >请复核旧技能权限。原来随工具默认开放的技能需重新选择。</template
        >
        <el-button size="small" @click="access().reviewLegacy = false"
          >确认已复核</el-button
        >
      </el-alert>
      <div class="skill-catalog" data-setting-id="skillAccess.read">
        <div class="catalog-header">
          <strong>已绑定与可选技能</strong>
          <el-button size="small" :loading="loading" @click="refresh">
            {{ error ? "重试" : "刷新" }}
          </el-button>
        </div>
        <el-alert v-if="error" type="error" :closable="false" :title="error" />
        <div v-else-if="!options.length && !loading" class="form-hint">
          暂无已启用技能。可以在技能管理器中安装或启用。
        </div>
        <div v-for="{ id, skill } in options" :key="id" class="skill-row">
          <div class="skill-label">
            <strong>{{ id }}</strong>
            <span v-if="skill?.description || !skill" class="form-hint">{{
              skill?.description ??
              (error || loading ? "可用性待确认" : "当前不可用")
            }}</span>
          </div>
          <div class="skill-actions">
            <div class="binding-control">
              <span aria-hidden="true">绑定</span>
              <el-switch
                :aria-label="`绑定 ${id}`"
                :model-value="isBound(id)"
                :disabled="!skill"
                @change="enableBinding(id, $event === true)"
              />
            </div>
            <el-checkbox
              v-if="skill"
              :aria-label="`${id} 读取说明免审批`"
              :model-value="settings?.bindings[id]?.autoApprove === true"
              :disabled="!isBound(id)"
              @change="access().bindings[id].autoApprove = $event === true"
              >读取说明免审批</el-checkbox
            >
            <el-button
              v-else-if="!error && !loading"
              size="small"
              text
              @click="removeBinding(id)"
            >
              移除
            </el-button>
          </div>
        </div>
      </div>
    </div>
    <div class="section-group shared-skill-settings">
      <h3 class="section-group-title">维护共享技能</h3>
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
.section-header,
.skill-prerequisites,
.skill-actions,
.binding-control,
.catalog-header,
.skill-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.section-header,
.catalog-header {
  justify-content: space-between;
}
.section-group-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}
.shared-skill-settings {
  margin-top: 20px;
}
.shared-skill-settings h3 {
  font-size: 15px;
}
.shared-skill-settings :deep(.el-form-item) {
  margin-bottom: 0;
}
.skill-prerequisites {
  flex-wrap: wrap;
  gap: 6px;
  margin: 8px 0;
  color: var(--el-text-color-secondary);
}
.skill-prerequisites .el-button {
  margin: 0;
}
.skill-catalog {
  margin-top: 12px;
}
.skill-row {
  padding: 8px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
  flex-wrap: wrap;
}
.skill-actions {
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
