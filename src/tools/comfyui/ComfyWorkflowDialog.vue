<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onMounted, ref } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import type {
  ComfyApp,
  ComfyMethods,
  WorkflowSpec,
} from "@/shared/runtime/comfyui";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { execute, query } from "./comfyClient";

type WorkflowFields = ComfyMethods["workflowFields"][1];
type InputDraft = WorkflowFields["inputs"][number] & {
  name: string;
  description: string;
  required: boolean;
  random: boolean;
};

const props = defineProps<{ app: ComfyApp }>();
const emit = defineEmits<{ close: []; saved: [ComfyApp] }>();
const errors = createModuleErrorHandler("comfyui/configure-workflow");
const app = props.app;
const existing = app.agent;
const workflow = ref(existing?.workflow ?? app.name);
const summary = ref(existing?.summary ?? "");
const guide = ref(existing?.guide ?? "");
const inputs = ref<InputDraft[]>([]);
const outputs = ref<WorkflowFields["outputs"]>([]);
const loaded = ref(false);
const saving = ref(false);
const problem = ref("");

const fieldKey = (field: { node: string; widget: string }) =>
  JSON.stringify([field.node, field.widget]);

async function loadFields() {
  problem.value = "";
  try {
    const fields = await query("workflowFields", { appId: app.appId });
    const saved = Object.entries(existing?.inputs ?? {});
    const savedInputs = new Map(
      saved.map(([name, binding]) => [fieldKey(binding), { ...binding, name }])
    );
    const names = new Set(saved.map(([name]) => name));
    inputs.value = fields.inputs.map((field) => {
      const binding = savedInputs.get(fieldKey(field));
      let name = binding?.name ?? (field.label.trim() || field.widget);
      if (!binding) {
        const base = name;
        for (let suffix = 2; names.has(name); suffix++)
          name = `${base} ${suffix}`;
        names.add(name);
      }
      return {
        ...field,
        name,
        selected: existing ? !!binding : field.selected,
        description: binding?.description ?? "",
        required: field.kind === "image" || !!binding?.required,
        random: binding?.randomValue === -1,
      };
    });
    outputs.value = fields.outputs.map((field) => ({
      ...field,
      selected: existing
        ? existing.outputs.includes(field.node)
        : field.selected,
    }));
    loaded.value = true;
  } catch (error) {
    problem.value =
      error instanceof Error ? error.message : "读取工作流字段失败";
    errors.handle(error, { showToUser: false });
  }
}

async function save() {
  if (saving.value || !loaded.value) return;
  const selected = inputs.value.filter((field) => field.selected);
  const names = selected.map((field) => field.name.trim());
  const selectedOutputs = outputs.value
    .filter((field) => field.selected)
    .map((field) => field.node);
  if (!workflow.value.trim()) {
    problem.value = "请填写工作流调用名";
    return;
  }
  if (names.some((name) => !name)) {
    problem.value = "请为每个公开字段填写调用名";
    return;
  }
  if (new Set(names).size !== names.length) {
    problem.value = "公开字段的调用名不能重复";
    return;
  }
  if (!selectedOutputs.length) {
    problem.value = "请选择至少一个图片成品";
    return;
  }

  const spec: WorkflowSpec = {
    workflow: workflow.value.trim(),
    summary: summary.value.trim(),
    guide: guide.value.trim() || undefined,
    inputs: Object.fromEntries(
      selected.map((field, index) => [
        names[index],
        {
          node: field.node,
          widget: field.widget,
          description: field.description.trim() || undefined,
          required: field.required,
          ...(field.random && { randomValue: -1 as const }),
        },
      ])
    ),
    outputs: selectedOutputs,
  };
  problem.value = "";
  saving.value = true;
  try {
    emit(
      "saved",
      await execute("configureWorkflow", { appId: app.appId, spec })
    );
  } catch (error) {
    problem.value =
      error instanceof Error ? error.message : "保存说明失败，请重试";
    errors.handle(error, { showToUser: false });
  } finally {
    saving.value = false;
  }
}

onMounted(loadFields);
</script>

<template>
  <BaseDialog
    :model-value="true"
    title="给 Agent 的说明"
    width="700px"
    :before-close="() => !saving"
    :close-on-backdrop-click="false"
    @update:model-value="emit('close')"
  >
    <el-form
      class="workflow-config"
      label-position="top"
      :disabled="saving"
      @submit.prevent="save"
    >
      <strong>{{ app.name }}</strong>
      <template v-if="loaded">
        <el-form-item label="工作流调用名" required>
          <el-input v-model="workflow" />
        </el-form-item>
        <el-form-item label="一句话用途">
          <el-input v-model="summary" />
        </el-form-item>
        <el-form-item label="使用说明">
          <el-input
            v-model="guide"
            type="textarea"
            :rows="4"
            placeholder="写下选用建议、成功案例和常见问题"
          />
        </el-form-item>

        <fieldset>
          <legend>公开输入</legend>
          <div v-for="field in inputs" :key="fieldKey(field)" class="binding">
            <el-checkbox v-model="field.selected">
              {{ field.label }}
              <small>节点 {{ field.node }} · {{ field.widget }}</small>
            </el-checkbox>
            <template v-if="field.selected">
              <div class="binding-text">
                <el-input
                  v-model="field.name"
                  :aria-label="`${field.label}的调用名`"
                  placeholder="字段调用名"
                />
                <el-input
                  v-model="field.description"
                  :aria-label="`${field.label}的说明`"
                  placeholder="字段说明"
                />
              </div>
              <div class="binding-options">
                <el-checkbox
                  v-model="field.required"
                  :disabled="field.kind === 'image'"
                  >必填</el-checkbox
                >
                <el-checkbox
                  v-if="field.kind === 'integer'"
                  v-model="field.random"
                  >传入 -1 时随机取值</el-checkbox
                >
              </div>
            </template>
          </div>
          <small v-if="!inputs.length">此工作流使用已保存的输入参数。</small>
        </fieldset>
        <fieldset>
          <legend>图片成品</legend>
          <div class="output-options">
            <el-checkbox
              v-for="field in outputs"
              :key="field.node"
              v-model="field.selected"
              >{{ field.label }}
              <small>节点 {{ field.node }}</small></el-checkbox
            >
          </div>
          <small v-if="!outputs.length">此工作流没有可选的图片成品。</small>
        </fieldset>
      </template>
      <span v-else-if="!problem" role="status">正在读取工作流字段…</span>
      <div v-if="problem" class="config-problem" role="alert">
        {{ problem }}
      </div>
      <el-button v-if="problem && !loaded" @click="loadFields">重试</el-button>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="emit('close')">取消</el-button>
      <el-button
        type="primary"
        :disabled="!loaded"
        :loading="saving"
        @click="save"
        >保存说明</el-button
      >
    </template>
  </BaseDialog>
</template>

<style scoped>
.workflow-config {
  display: grid;
  gap: 14px;
  max-height: 66vh;
  overflow: auto;
  padding: 2px;
}
.workflow-config :deep(.el-form-item) {
  margin-bottom: 0;
}
fieldset {
  display: grid;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
}
legend {
  padding: 0 4px;
  font-weight: 600;
}
.binding + .binding {
  border-top: 1px solid var(--el-border-color);
}
.binding-text {
  display: grid;
  grid-template-columns: minmax(120px, 1fr) minmax(160px, 2fr);
  gap: 8px;
}
.binding-options,
.output-options {
  display: flex;
  flex-wrap: wrap;
}
small {
  color: var(--el-text-color-secondary);
}
.config-problem {
  color: var(--el-color-danger);
}
@media (max-width: 520px) {
  .binding-text {
    grid-template-columns: 1fr;
  }
}
</style>
