<!-- Copyright 2026 miaotouy(Github@miaotouy); SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import type { JsonValue } from "@aiohub/llm-core";
import type { ChatAgent } from "@/shared/agents/types";
import {
  ownsPresetSource,
  type PresetSourceAnchor,
} from "@/shared/chat/anchors";
import { getMessageText } from "@/shared/chat/content";
import {
  VCP_CONTEXT_BRIDGE,
  VCP_CONTEXT_TOOL_ID,
  VCP_MEMORY_SOURCE,
  VCP_ENVIRONMENT_SOURCE,
  readVcpEnvironmentConfig,
  readVcpMemoryConfig,
} from "@/shared/vcp/agent-contribution";
import {
  buildDiaryDirective,
  createVcpEnvironmentAnchor,
  createVcpMemoryAnchor,
  planVcpMemoryMigration,
  vcpMemoryDirective,
  scanDiaryDirectives,
  type DiaryMode,
} from "@/shared/vcp/memory";
import { useVcpRuntimeStore } from "../../stores/vcpRuntimeStore";
import { toolCatalog } from "@/services/tool-catalog";
import { customMessage } from "@/utils/customMessage";
import BaseDialog from "@/components/common/BaseDialog.vue";

const props = defineProps<{ modelValue?: JsonValue; agent: ChatAgent }>();
const emit = defineEmits<{ "update:modelValue": [value: JsonValue] }>();
const router = useRouter();
const runtime = useVcpRuntimeStore();
const memory = computed(() => readVcpMemoryConfig(props.modelValue));
const namespace = () =>
  props.modelValue &&
  typeof props.modelValue === "object" &&
  !Array.isArray(props.modelValue)
    ? props.modelValue
    : {};
function update(patch: Partial<ReturnType<typeof readVcpMemoryConfig>>) {
  const previous = namespace();
  const savedMemory =
    previous.memory &&
    typeof previous.memory === "object" &&
    !Array.isArray(previous.memory)
      ? previous.memory
      : {};
  emit("update:modelValue", {
    ...previous,
    memory: { ...savedMemory, ...memory.value, ...patch },
  });
}
function setEnabled(enabled: boolean) {
  update({ enabled });
  if (enabled && !ownsPresetSource(props.agent, VCP_MEMORY_SOURCE)) {
    props.agent.presetMessages = [
      ...(props.agent.presetMessages ?? []),
      createVcpMemoryAnchor(),
    ];
    props.agent.presetSources = [
      ...(props.agent.presetSources ?? []),
      VCP_MEMORY_SOURCE,
    ];
  }
}
const environment = computed(() => readVcpEnvironmentConfig(props.modelValue));
const environmentAnchor = computed(() =>
  props.agent.presetMessages?.find(
    (message) => message.type === VCP_ENVIRONMENT_SOURCE
  )
);
const environmentMacros = computed(
  () =>
    runtime.snapshot?.distributed.bridgeManifests.find(
      (plugin) => plugin.name === VCP_CONTEXT_BRIDGE
    )?.capabilities.contextMacros
);
function updateEnvironment(
  patch: Partial<ReturnType<typeof readVcpEnvironmentConfig>>
) {
  emit("update:modelValue", {
    ...namespace(),
    environment: { ...environment.value, ...patch },
  });
  if (patch.enabled && !ownsPresetSource(props.agent, VCP_ENVIRONMENT_SOURCE)) {
    props.agent.presetMessages = [
      ...(props.agent.presetMessages ?? []),
      createVcpEnvironmentAnchor(),
    ];
    props.agent.presetSources = [
      ...(props.agent.presetSources ?? []),
      VCP_ENVIRONMENT_SOURCE,
    ];
  }
}
function appendEnvironmentMacro(name: string) {
  updateEnvironment({
    template: [environment.value.template.trimEnd(), `{{${name}}}`]
      .filter(Boolean)
      .join("\n"),
  });
}
const status = computed(() => {
  if (runtime.error) return `连接状态读取失败：${runtime.error}`;
  if (!runtime.snapshot) return "正在读取连接状态…";
  if (runtime.snapshot.endpoints.distributed !== "connected")
    return "桥接尚未连接。使用普通模型渠道时，请先连接 VCP 分布式端点。";
  const bridge = toolCatalog.snapshot.value.find(
    (tool) => tool.id === VCP_CONTEXT_TOOL_ID
  );
  return bridge?.enabled &&
    bridge.methods.some((method) => method.name === "ResolveContext")
    ? environmentMacros.value
      ? "上下文桥已就绪，可展开环境宏和召回记忆。"
      : "上下文桥已就绪，可在请求前召回记忆。"
    : "请开启工具桥接并刷新清单，确认「VCP 上下文桥接器」已启用。";
});
const anchor = computed(() =>
  props.agent.presetMessages?.find(
    (message) => message.type === VCP_MEMORY_SOURCE
  )
);
const legacy = computed(() =>
  (props.agent.presetMessages ?? []).filter(
    (message) =>
      message.type !== VCP_MEMORY_SOURCE &&
      message.type !== VCP_ENVIRONMENT_SOURCE &&
      message.isEnabled !== false &&
      vcpMemoryDirective.test(getMessageText(message))
  )
);
const migrations = computed(() =>
  legacy.value.flatMap((message) => {
    const plan = planVcpMemoryMigration(message);
    return plan ? [{ original: message, ...plan }] : [];
  })
);
const migrationId = ref("");
const migration = computed(() =>
  migrations.value.find((entry) => entry.original.id === migrationId.value)
);
const migrationVisible = ref(false);
const canMigrate = computed(
  () => !anchor.value && !memory.value.directiveText.trim()
);
function applyMigration() {
  const selected = migration.value;
  if (!selected || !canMigrate.value) return;
  props.agent.presetMessages = props.agent.presetMessages?.map((message) =>
    message.id === selected.original.id ? selected.message : message
  );
  props.agent.presetSources = [
    ...new Set<PresetSourceAnchor>([
      ...(props.agent.presetSources ?? []),
      VCP_MEMORY_SOURCE,
    ]),
  ];
  update({ enabled: true, directiveText: selected.directiveText });
  migrationVisible.value = false;
  customMessage.success("已移入编辑草稿，保存智能体后生效");
}
const diaryName = ref("");
const mode = ref<DiaryMode>("dynamic");
const editableDirectives = computed(() =>
  scanDiaryDirectives(memory.value.directiveText)
);
const editingDirective = ref<{ start: number; raw: string }>();
function editDirective(
  directive: ReturnType<typeof scanDiaryDirectives>[number]
) {
  editingDirective.value = { start: directive.start, raw: directive.raw };
  diaryName.value = directive.name;
  mode.value = directive.mode;
  multiplier.value = directive.multiplier;
  modifiers.value = directive.modifiers;
}
function cancelDirectiveEdit() {
  editingDirective.value = undefined;
  diaryName.value = "";
}
const multiplier = ref(1);
const modifiers = ref("RiverMemo::Time");
function appendDirective() {
  try {
    const directive = buildDiaryDirective(
      diaryName.value,
      mode.value,
      multiplier.value,
      modifiers.value
    );
    const editing = editingDirective.value;
    if (editing) {
      const text = memory.value.directiveText;
      if (
        text.slice(editing.start, editing.start + editing.raw.length) !==
        editing.raw
      ) {
        customMessage.warning("原指令已变化，请重新选择要修改的指令");
        return;
      }
      update({
        directiveText:
          text.slice(0, editing.start) +
          directive +
          text.slice(editing.start + editing.raw.length),
      });
    } else
      update({
        directiveText: [memory.value.directiveText.trimEnd(), directive]
          .filter(Boolean)
          .join("\n"),
      });
    cancelDirectiveEdit();
  } catch (error) {
    customMessage.warning((error as Error).message);
  }
}
</script>

<template>
  <section class="vcp-memory-section">
    <div class="section-heading">
      <h3>VCP 记忆</h3>
      <el-switch
        :model-value="memory.enabled"
        aria-label="启用 VCP 记忆"
        @update:model-value="
          (value: string | number | boolean) => setEnabled(!!value)
        "
      />
    </div>
    <p class="hint">
      配置本轮日记与知识库召回，消息位置、角色和渠道条件在预设的「VCP
      记忆」中调整。
    </p>
    <p role="status" class="hint">{{ status }}</p>
    <el-button link type="primary" @click="router.push('/vcp-connector')"
      >连接与工具桥接设置</el-button
    >
    <el-form-item label="召回指令">
      <el-input
        :model-value="memory.directiveText"
        type="textarea"
        :rows="7"
        placeholder="《《工作日记本::RiverMemo::Time》》"
        @update:model-value="
          (directiveText: string) => update({ directiveText })
        "
      />
    </el-form-item>
    <p class="hint" v-pre>日记本名可用 {{agent}} 跟随智能体名称。</p>
    <div v-if="editableDirectives.length" class="directive-list">
      <el-button
        v-for="directive in editableDirectives"
        :key="directive.start"
        text
        size="small"
        :title="directive.raw"
        @click="editDirective(directive)"
        >编辑 {{ directive.name }}</el-button
      >
    </div>
    <div class="directive-builder">
      <el-input
        v-model="diaryName"
        aria-label="日记名称"
        placeholder="日记本或知识库名称"
      />
      <el-select v-model="mode" aria-label="召回方式"
        ><el-option label="动态召回 《《》》" value="dynamic" /><el-option
          label="固定召回 [[ ]]"
          value="fixed" /><el-option
          label="动态引入 &lt;&lt; &gt;&gt;"
          value="directDynamic" /><el-option
          label="静态引入 {{ }}"
          value="directStatic"
      /></el-select>
      <el-input-number
        v-if="mode === 'dynamic' || mode === 'fixed'"
        v-model="multiplier"
        :min="0.1"
        :step="0.1"
        aria-label="K 倍率"
      />
      <el-input
        v-model="modifiers"
        aria-label="召回修饰符"
        placeholder="修饰符，如 RiverMemo::Time"
      />
      <el-button :disabled="!diaryName.trim()" @click="appendDirective">{{
        editingDirective ? "应用修改" : "添加指令"
      }}</el-button>
      <el-button v-if="editingDirective" @click="cancelDirectiveEdit"
        >取消编辑</el-button
      >
    </div>
    <p class="hint">
      可直接粘贴复杂指令及周边文本。检索参数沿用 VCP 服务端配置。
    </p>
    <p v-if="memory.enabled && !anchor" class="hint">
      记忆来源锚点已删除，可在角色设定的预设消息中重新添加。
    </p>
    <p v-else-if="memory.enabled && anchor?.isEnabled === false" class="hint">
      预设中的记忆来源已关闭。
    </p>
    <el-alert
      v-if="memory.enabled && memory.directiveText.trim() && legacy.length"
      type="warning"
      :closable="false"
      :title="`旧预设仍含记忆指令，可能重复召回：${legacy.map((message) => message.name || '未命名消息').join('、')}`"
    />
    <div v-if="migrations.length && canMigrate" class="migration-actions">
      <el-select
        v-model="migrationId"
        placeholder="选择旧记忆消息"
        aria-label="待迁移的消息"
        ><el-option
          v-for="entry in migrations"
          :key="entry.original.id"
          :value="entry.original.id"
          :label="entry.original.name || '未命名消息'"
      /></el-select>
      <el-button :disabled="!migration" @click="migrationVisible = true"
        >预览移入配置</el-button
      >
    </div>
    <div class="section-heading environment-heading">
      <h3>VCP 环境</h3>
      <el-switch
        :model-value="environment.enabled"
        aria-label="启用 VCP 环境"
        @update:model-value="
          (value: string | number | boolean) =>
            updateEnvironment({ enabled: !!value })
        "
      />
    </div>
    <p class="hint">
      展开后的内容会发给本轮模型。可在预设的「VCP 环境」中调整位置和渠道条件。
    </p>
    <el-form-item label="环境模板">
      <el-input
        :model-value="environment.template"
        type="textarea"
        :rows="4"
        placeholder="{{Date}} {{Today}} {{Festival}}"
        @update:model-value="
          (template: string) => updateEnvironment({ template })
        "
      />
    </el-form-item>
    <el-select
      :model-value="null"
      filterable
      placeholder="插入 VCP 环境宏"
      aria-label="插入 VCP 环境宏"
      @change="appendEnvironmentMacro"
    >
      <el-option label="角色表情包清单" value="vcp_emoticons" />
      <el-option label="角色表情包目录名" value="vcp_emoticons_dir" />
      <el-option label="连接器图床根地址" value="vcp_image_base" />
      <el-option
        v-for="name in environmentMacros"
        :key="name"
        :label="name"
        :value="name"
      />
    </el-select>
    <p
      v-if="
        !environmentMacros?.length &&
        environment.enabled &&
        runtime.snapshot?.distributed.bridgeStatus === 'ready'
      "
      class="hint"
    >
      普通模型渠道需要新版上下文桥，请更新后刷新工具清单。
    </p>
    <p class="hint" v-pre>
      可直接填写
      {{ VarSystemInfo }}、{{ TarSysPrompt }}、{{ SarPrompt1 }}、{{agent:别名}}
      或 {{toolbox:别名}}。
    </p>
    <p v-if="environment.enabled && !environmentAnchor" class="hint">
      请在预设消息中重新添加「VCP 环境」。
    </p>
    <p
      v-else-if="environment.enabled && environmentAnchor?.isEnabled === false"
      class="hint"
    >
      预设中的环境来源已关闭。
    </p>
    <BaseDialog
      v-model="migrationVisible"
      title="将旧记忆指令移入配置"
      width="680px"
      height="auto"
    >
      <template #content
        ><div v-if="migration" class="migration-preview">
          <p>
            日记指令将保存到当前配置，原消息保留角色、位置、条件及周边内容。此次修改随智能体保存生效。
          </p>
          <h4>召回指令</h4>
          <pre>{{ migration.directiveText }}</pre>
          <h4>原消息改为来源模板</h4>
          <pre>{{ migration.template }}</pre>
          <el-button type="primary" @click="applyMigration"
            >应用到草稿</el-button
          >
        </div></template
      >
    </BaseDialog>
  </section>
</template>

<style scoped>
.vcp-memory-section {
  margin-top: 24px;
  padding-top: 20px;
  border-top: 1px solid var(--el-border-color-lighter);
}
.environment-heading {
  margin-top: 24px;
}
.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
h3 {
  margin: 0;
  font-size: 16px;
  color: var(--el-text-color-primary);
}
.hint {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.el-form-item {
  margin-top: 16px;
}
.directive-builder,
.migration-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 16px 0;
}
.directive-builder .el-input {
  flex: 1 1 200px;
}
.directive-builder .el-select,
.migration-actions .el-select {
  width: 180px;
}
.migration-preview pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 12px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  border-radius: 4px;
}
</style>
