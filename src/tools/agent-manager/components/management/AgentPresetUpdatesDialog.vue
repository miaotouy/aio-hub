<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { cloneDeep, isEqual, pick } from "lodash-es";
import {
  adoptInstructions,
  instructionChanges,
  greetingChanges,
} from "../../services/presetDifferences";
import AgentPresetDiff from "./AgentPresetDiff.vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { chatModels } from "@/composables/chatModels";
import { presetReleaseNotes } from "@/config/agent-presets";
import type { AgentEditData, ChatAgent } from "@/shared/agents/types";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
import { useAgentStore } from "../../stores/agentStore";
import { useAgentPresetUpdates } from "../../composables/useAgentPresetUpdates";
import {
  newPresetName,
  presetEditorData,
  presetOrigin,
  presetUpdateBlocker,
  presetUpdatePatch,
  type PresetSection,
  type VersionedPreset,
  suggestedPresetId,
} from "../../services/presetUpdates";
import { prepareAgentPreset } from "../../services/prepareAgentPreset";
import AgentPresetReview from "./AgentPresetReview.vue";
import AgentPresetPreview from "./AgentPresetPreview.vue";

const props = defineProps<{ targetId: string }>();
const emit = defineEmits<{
  close: [];
  create: [data: Partial<AgentEditData>];
}>();
const store = useAgentStore();
const { catalog, updates, isLoading, loadPresets } = useAgentPresetUpdates();
const { enabledProfiles } = useLlmProfiles();
const errorHandler = createModuleErrorHandler("agent-manager/template-updates");
const agentId = ref(props.targetId);
const templateId = ref("");
const section = ref("角色指令");
const busy = ref(false);
const agent = computed(() => store.getAgentById(agentId.value));
const preset = computed(() => catalog.value.get(templateId.value));
const origin = computed(() => agent.value?.presetOrigin);
const following = computed(
  () => !!origin.value && origin.value.id === templateId.value
);
const pending = computed(
  () => following.value && updates.value.has(agentId.value)
);
const choices = computed(() =>
  [...store.sortedAgents].sort(
    (a, b) => Number(updates.value.has(b.id)) - Number(updates.value.has(a.id))
  )
);
const notes = computed(
  () =>
    preset.value &&
    presetReleaseNotes[`${preset.value.id}@${preset.value.agentVersion}`]
);

// When opening the catalog, prioritize a pending role, then a recognizable legacy role.
watch(
  catalog,
  (items) => {
    if (!items.size || templateId.value) return;
    if (!agentId.value) {
      agentId.value =
        choices.value.find(
          (a) => updates.value.has(a.id) || items.has(suggestedPresetId(a))
        )?.id ?? "";
    }
    templateId.value = agent.value
      ? suggestedPresetId(agent.value)
      : (items.keys().next().value ?? "");
  },
  { immediate: true }
);
function selectAgent(id: string) {
  const selected = store.getAgentById(id);
  if (selected) templateId.value = suggestedPresetId(selected);
}

const review = shallowRef<{
  id: string;
  revision: number;
  generation: number;
  template: VersionedPreset;
}>();
const sections = ref<PresetSection[]>([]);
const picked = ref<number[]>([]);
const keepReminder = ref(false);
const instructions = computed(() =>
  agent.value && preset.value
    ? instructionChanges(agent.value, preset.value)
    : []
);
const greetings = computed(() =>
  agent.value && preset.value ? greetingChanges(agent.value, preset.value) : []
);
const generation = computed(
  () => store.repositoryGenerations[agentId.value] ?? 0
);
const undo = shallowRef<{
  id: string;
  revision: number;
  generation: number;
  before: Partial<ChatAgent>;
  after: Partial<ChatAgent>;
}>();
const canUndo = computed(() => {
  const saved = undo.value;
  return (
    saved &&
    agent.value?.id === saved.id &&
    agent.value.repositoryRevision === saved.revision &&
    generation.value === saved.generation &&
    !store.repositoryUpdates[saved.id] &&
    isEqual(pick(agent.value, Object.keys(saved.after)), saved.after)
  );
});
watch(
  [agentId, preset, () => agent.value?.repositoryRevision, generation],
  () => {
    picked.value = [];
    sections.value = [];
    keepReminder.value = false;
  }
);
watch([agentId, preset], () => {
  section.value = agent.value ? "角色指令" : "概览";
});
watch(
  () => picked.value.length,
  (count, previous) => {
    if (!!count !== !!previous) {
      sections.value = [];
      keepReminder.value = !!count && pending.value;
    }
  }
);
const blocker = computed(() => {
  const target = agent.value;
  if (!target || !preset.value) return "";
  if (store.repositoryUpdates[target.id] || target.repositoryRevision == null)
    return "请先在编辑器中确认并保存当前角色，再回来对照。";
  return presetUpdateBlocker(target, preset.value);
});
const stale = computed(() => {
  const opened = review.value;
  return (
    !!opened &&
    (!!blocker.value ||
      agent.value?.id !== opened.id ||
      agent.value.repositoryRevision !== opened.revision ||
      (store.repositoryGenerations[opened.id] ?? 0) !== opened.generation ||
      preset.value !== opened.template)
  );
});
function startReview() {
  const target = agent.value;
  if (
    busy.value ||
    blocker.value ||
    target?.repositoryRevision == null ||
    !preset.value
  )
    return;
  review.value = {
    id: target.id,
    revision: target.repositoryRevision,
    generation: store.repositoryGenerations[target.id] ?? 0,
    template: preset.value,
  };
}
async function applyUpdate() {
  const opened = review.value;
  if (
    !opened ||
    stale.value ||
    busy.value ||
    (!sections.value.length && !picked.value.length)
  )
    return;
  const selected = [...sections.value];
  const items = [...picked.value];
  const retain = pending.value && keepReminder.value;
  let before: Partial<ChatAgent> = {};
  busy.value = true;
  try {
    await store.saveAgentDraft(opened.id, (current) => {
      if (stale.value || current.repositoryRevision !== opened.revision)
        throw new Error("角色已变化，请重新对照");
      const patch = items.length
        ? adoptInstructions(current, opened.template, items)
        : presetUpdatePatch(current, opened.template, selected);
      if (retain) delete patch.presetOrigin;
      // Only restore fields actually updated. Explicit defaults clear fields missing on legacy roles.
      before = cloneDeep(
        pick(
          {
            presetOrigin: current.presetOrigin ?? null,
            presetMessages: current.presetMessages ?? [],
            presetGroups: current.presetGroups ?? [],
            presetSources: current.presetSources ?? [],
            displayPresetCount: current.displayPresetCount ?? 0,
            greetings: current.greetings ?? [],
            defaultGreetingId: current.defaultGreetingId ?? "",
          },
          Object.keys(patch)
        )
      );
      return patch;
    });
    const updated = store.getAgentById(opened.id);
    if (updated?.repositoryRevision != null) {
      undo.value = {
        id: opened.id,
        revision: updated.repositoryRevision,
        generation: opened.generation,
        before,
        after: cloneDeep(pick(updated, Object.keys(before))),
      };
    }
    customMessage.success(
      items.length
        ? `已采纳 ${items.length} 条指令`
        : selected.includes("greetings")
          ? "已更新所选内容，新建对话即可体验新版开局"
          : "已更新角色指令与注入来源"
    );
    review.value = undefined;
  } catch (error) {
    errorHandler.error(error, "更新失败，请重新对照后再试");
    await store.loadAgents(true);
    review.value = undefined;
  } finally {
    busy.value = false;
  }
}
async function undoUpdate() {
  const saved = undo.value;
  if (!saved || !canUndo.value || busy.value) return;
  busy.value = true;
  try {
    await store.saveAgentDraft(saved.id, (current) => {
      if (!canUndo.value || current.repositoryRevision !== saved.revision)
        throw new Error("角色已变化");
      return saved.before;
    });
    undo.value = undefined;
    customMessage.success("已撤销刚才的更新");
  } catch (error) {
    errorHandler.error(error, "撤销失败，请重新对照当前角色");
    await store.loadAgents(true);
  } finally {
    busy.value = false;
  }
}

async function saveReminder(next: ChatAgent["presetOrigin"]) {
  const target = agent.value;
  if (!target || busy.value) return;
  busy.value = true;
  try {
    await store.saveAgentDraft(target.id, () => ({ presetOrigin: next }));
    customMessage.success(
      next?.skippedVersion
        ? "已跳过此版，下次更新时再提醒"
        : next
          ? "已开启模板更新提醒"
          : "已停止跟随模板"
    );
  } catch (error) {
    errorHandler.error(error, "保存模板提醒失败，请刷新角色后重试");
  } finally {
    busy.value = false;
  }
}

async function create() {
  const selected = preset.value;
  if (!selected || busy.value) return;
  const models = chatModels(enabledProfiles.value);
  const model =
    models.find(
      (m) =>
        m.profile.id === agent.value?.profileId &&
        m.model.id === agent.value?.modelId
    ) ?? models[0];
  if (!model) return customMessage.info("请先在渠道管理中添加对话模型");
  busy.value = true;
  try {
    await prepareAgentPreset(selected);
    const draft = presetEditorData(selected, model.profile.id, model.model.id);
    draft.displayName = newPresetName(selected, store.agents);
    emit("create", draft);
    emit("close");
  } catch (error) {
    errorHandler.error(error, "准备新版模板失败");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <BaseDialog
    :model-value="true"
    :title="review ? '更新当前角色' : '模板更新'"
    width="920px"
    max-width="94vw"
    :before-close="() => !busy"
    @update:model-value="emit('close')"
  >
    <template v-if="review">
      <p v-if="stale && !busy" role="alert">
        角色或模板已变化，请返回对照，重新确认要替换的内容。
      </p>
      <AgentPresetReview
        v-else-if="agent && !stale"
        v-model="sections"
        v-model:keep-reminder="keepReminder"
        :pending="pending"
        :instructions="instructions"
        :greetings="greetings"
        :picked="picked"
        :agent="agent"
        :preset="review.template"
        :busy="busy"
      />
    </template>
    <div v-show="!review" class="panel">
      <div v-if="canUndo" class="undo" role="status">
        <span
          >已更新
          {{
            agent?.displayName || agent?.name
          }}，关闭前可撤销最近一次更新。</span
        >
        <el-button link type="primary" :disabled="busy" @click="undoUpdate"
          >撤销本次更新</el-button
        >
      </div>
      <div class="columns">
        <div class="field">
          <span
            >当前角色{{
              updates.size ? ` · ${updates.size} 个有更新` : ""
            }}</span
          >
          <el-select
            v-model="agentId"
            filterable
            clearable
            :value-on-clear="''"
            :disabled="busy"
            placeholder="选择要对照的角色"
            aria-label="当前角色"
            @change="selectAgent"
          >
            <el-option
              v-for="a in choices"
              :key="a.id"
              :value="a.id"
              :label="a.displayName || a.name"
            >
              {{ a.displayName || a.name
              }}<span v-if="updates.has(a.id)" class="accent"> · 有更新</span>
            </el-option>
          </el-select>
        </div>
        <div class="field">
          <span>内置模板</span>
          <el-select
            v-model="templateId"
            filterable
            :loading="isLoading"
            :disabled="busy"
            placeholder="选择模板"
            aria-label="内置模板"
          >
            <el-option
              v-for="p in catalog.values()"
              :key="p.id"
              :value="p.id"
              :label="`${p.displayName || p.name} · ${p.agentVersion}`"
            />
          </el-select>
        </div>
      </div>
      <template v-if="preset">
        <div class="release">
          <strong>{{ notes ? "本版变化" : "模板简介" }}</strong>
          <span>{{ notes || preset.description }}</span>
        </div>
        <el-segmented
          v-model="section"
          :options="['概览', '角色指令', '开局']"
          aria-label="对照内容"
        />
        <template v-if="agent">
          <AgentPresetDiff
            v-show="section === '角色指令'"
            v-model="picked"
            :key="`i:${agentId}:${templateId}:${agent.repositoryRevision}`"
            :rows="instructions"
            :disabled="busy || !!blocker"
            instructions
          />
          <AgentPresetDiff
            v-show="section === '开局'"
            v-model="picked"
            :key="`g:${agentId}:${templateId}:${agent.repositoryRevision}`"
            :rows="greetings"
            :disabled="busy || !!blocker"
            :instructions="false"
          />
        </template>
        <div
          v-if="!agent || section === '概览'"
          class="columns previews"
          :key="`${agentId}:${templateId}:${section}`"
        >
          <div class="pane">
            <template v-if="agent">
              <h4>
                {{ agent.displayName || agent.name }}
                <small v-if="agent.agentVersion"
                  >配置 {{ agent.agentVersion }}</small
                >
              </h4>
              <AgentPresetPreview :config="agent" :section="section" />
            </template>
            <p v-else class="muted">选择现有角色，对照指令和开局。</p>
          </div>
          <div class="pane">
            <h4>
              {{ preset.displayName || preset.name }}
              <small>模板 {{ preset.agentVersion }}</small>
            </h4>
            <AgentPresetPreview :config="preset" :section="section" />
          </div>
        </div>
        <div class="muted" v-if="blocker">{{ blocker }}</div>
        <div class="muted" v-if="preset.builtinSkillIds?.length">
          另建时会安装或检查手册技能，并允许文件工具读取手册资料目录。
        </div>
        <div class="muted" v-else-if="preset.id === 'aio-vcp-nova'">
          新版需要配置 VCP 才能查日记。召回的日记会随请求发给所选模型。
        </div>
        <div class="muted" v-else>
          另建会先打开编辑器，保存后生成独立角色，原角色和会话保留。
        </div>
      </template>
      <div v-else class="empty">
        <span v-if="isLoading">正在加载内置模板…</span>
        <template v-else-if="!catalog.size || templateId">
          <span>模板暂时不可用，请重新加载或选择其他模板。</span>
          <el-button link type="primary" @click="loadPresets"
            >重新加载</el-button
          >
        </template>
        <span v-else>选择一个内置模板，对照角色指令、开局和参数。</span>
      </div>
    </div>
    <template #footer>
      <div v-if="review" class="actions">
        <el-button :disabled="busy" @click="review = undefined"
          >返回对照</el-button
        >
        <div class="spacer" />
        <el-button
          type="primary"
          :loading="busy"
          :disabled="stale || (!picked.length && !sections.length)"
          @click="applyUpdate"
          >{{
            picked.length ? `确认采纳 ${picked.length} 条` : "确认替换所选内容"
          }}</el-button
        >
      </div>
      <div v-else class="actions">
        <template v-if="agent && origin">
          <span class="muted"
            >已跟随
            {{
              catalog.get(origin.id)?.displayName ||
              catalog.get(origin.id)?.name ||
              "原模板"
            }}（从 {{ origin.baseVersion }} 起）</span
          >
          <el-button link :disabled="busy" @click="saveReminder(null)"
            >停止跟随</el-button
          >
          <el-button
            v-if="pending && preset"
            :disabled="busy"
            @click="
              saveReminder({ ...origin, skippedVersion: preset.agentVersion })
            "
            >跳过此版</el-button
          >
          <el-button
            v-else-if="
              following &&
              origin.skippedVersion === preset?.agentVersion &&
              preset
            "
            :disabled="busy"
            @click="
              saveReminder({ id: origin.id, baseVersion: origin.baseVersion })
            "
            >恢复此版提醒</el-button
          >
        </template>
        <el-button
          v-else-if="agent && preset"
          :disabled="busy"
          @click="saveReminder(presetOrigin(preset))"
          >从下一版起提醒我</el-button
        >
        <div class="spacer" />
        <el-button
          v-if="picked.length"
          :disabled="busy"
          link
          @click="picked = []"
          >清空选择</el-button
        >
        <el-button :disabled="busy" @click="emit('close')">关闭</el-button>
        <el-button
          :type="agent && !blocker ? 'default' : 'primary'"
          :disabled="!preset || busy"
          @click="create"
          >另建新版…</el-button
        >
        <el-button
          v-if="agent && preset"
          type="primary"
          :disabled="busy || !!blocker"
          @click="startReview"
          >{{
            picked.length ? `采纳所选 ${picked.length} 条…` : "整组更新…"
          }}</el-button
        >
      </div>
    </template>
  </BaseDialog>
</template>

<style scoped>
.undo {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 14px;
  color: var(--text-color-secondary);
}
.panel,
.field {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.field {
  min-width: 0;
  gap: 6px;
  font-size: 13px;
  color: var(--text-color-secondary);
}
.release {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 12px;
  line-height: 1.6;
}
.release strong,
.accent {
  color: var(--primary-color);
}
.previews {
  height: clamp(200px, 39vh, 465px);
}
.pane {
  overflow: auto;
  scrollbar-gutter: stable;
  padding: 14px 16px;
  background: var(--card-bg);
  border: 1px solid var(--border-color);
  border-radius: 10px;
}
h4 {
  margin: 0 0 12px;
  overflow-wrap: anywhere;
}
small,
.muted {
  color: var(--text-color-secondary);
  font-weight: normal;
  font-size: 13px;
}
small {
  margin-left: 6px;
}
.empty {
  padding: 32px 0;
  text-align: center;
}
.actions {
  width: 100%;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.actions :deep(.el-button) {
  margin: 0;
}
.spacer {
  flex: 1;
}
@media (max-width: 650px) {
  .columns {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .previews {
    height: auto;
  }
  .pane {
    max-height: 32vh;
  }
}
</style>
