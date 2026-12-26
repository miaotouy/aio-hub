<!-- Copyright 2026 miaotouy(Github@miaotouy) | SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  classifyProbeError,
  resolveChannelCandidates,
  resolveProbePlan,
  type ChannelTarget,
  type LlmOperation,
} from "@aiohub/llm-core";
import { getAdapterLabel } from "@/config/llm-routing";
import type { LlmModelInfo, LlmProfile } from "@/types/llm-profiles";
import { createChannelProbeService } from "../probe/channel-probe-service";
import { probeTranscriptionMember } from "./virtual-member-transcription";

const props = defineProps<{
  profile: LlmProfile;
  profiles: LlmProfile[];
  logicalModel: LlmModelInfo;
  operation: LlmOperation;
  target: ChannelTarget;
  position: number;
  last: boolean;
}>();
const emit = defineEmits<{ move: [offset: number] }>();
const service = createChannelProbeService();

// A broken sibling should not prevent checking a valid physical member.
const resolution = computed(() => {
  const { profile, profiles, logicalModel, operation, target } = props;
  try {
    const [candidate] = resolveChannelCandidates({
      profile: {
        ...profile,
        models: [
          { ...logicalModel, virtualBindings: { [operation]: [target] } },
        ],
      },
      profiles,
      modelId: logicalModel.id,
      operation,
      allowDisabledProfile: true,
    });
    return { candidate };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
});
const member = computed(() =>
  props.profiles.find((p) => p.id === props.target.profileId)
);
const model = computed(() =>
  member.value?.models.find((m) => m.id === props.target.modelId)
);
const role = computed(() =>
  props.position === 0 ? "主用" : `备用 ${props.position}`
);
const targetLabel = computed(
  () =>
    `${member.value?.name || props.target.profileId} / ${model.value?.name || props.target.modelId}`
);
const plan = computed(() => {
  if (props.operation === "transcription")
    return { supported: true, requiresExplicitConsent: false };
  return resolveProbePlan(model.value ?? { id: props.target.modelId }, {
    capability: props.operation,
  });
});

type Mode = "inference" | "tools";
type Result = {
  success: boolean;
  detail?: string;
  totalMs: number;
  testedAt: number;
};
const results = ref<Partial<Record<Mode, Result>>>({});
const active = ref<Mode>();
let controller: AbortController | undefined;
function cancel() {
  controller?.abort();
  active.value = undefined;
}
onBeforeUnmount(cancel);
watch(
  [() => resolution.value.candidate?.adapterId, () => member.value?.baseUrl],
  () => {
    cancel();
    results.value = {};
  }
);

async function run(mode: Mode, allowCostlyMedia = false) {
  const { candidate } = resolution.value;
  const { operation } = props;
  if (
    !candidate ||
    active.value ||
    !plan.value.supported ||
    (mode === "tools" && operation !== "chat")
  )
    return;
  controller = new AbortController();
  const { signal } = controller;
  active.value = mode;
  delete results.value[mode];
  const input = {
    profile: candidate.profile,
    modelId: candidate.model.id,
    signal,
  };
  const start = performance.now();
  try {
    const result =
      mode === "tools"
        ? await service.probeTools(input)
        : operation === "transcription"
          ? await probeTranscriptionMember(input)
          : await service.probe({
              ...input,
              kind: "inference",
              capability: operation,
              allowCostlyMedia,
            });
    if (signal.aborted) return;
    const { success, totalMs, testedAt } = result;
    const detail = success ? result.responsePreview : result.errorMessage;
    results.value[mode] = { success, totalMs, testedAt, detail };
  } catch (error) {
    if (!signal.aborted)
      results.value[mode] = {
        success: false,
        detail: classifyProbeError(error).message,
        totalMs: performance.now() - start,
        testedAt: Date.now(),
      };
  } finally {
    if (!signal.aborted) active.value = undefined;
  }
}
</script>

<template>
  <section class="candidate-row" :aria-label="`${role} ${targetLabel}`">
    <div class="candidate-info">
      <span class="role">{{ role }}</span>
      <div class="target">
        <strong>{{ targetLabel }}</strong>
        <div class="metadata">
          <span v-if="model?.name && model.name !== target.modelId">{{
            target.modelId
          }}</span>
          <span v-if="resolution.candidate">{{
            getAdapterLabel(resolution.candidate.adapterId)
          }}</span>
        </div>
      </div>
      <div class="actions">
        <el-button
          text
          size="small"
          :disabled="position === 0"
          @click="emit('move', -1)"
          >上移</el-button
        >
        <el-button text size="small" :disabled="last" @click="emit('move', 1)"
          >下移</el-button
        >
      </div>
    </div>
    <div v-if="resolution.error" class="error">{{ resolution.error }}</div>
    <div v-else-if="!plan.supported" class="metadata">
      该用途暂未提供手动探测
    </div>
    <div v-else class="actions">
      <template v-if="active">
        <span role="status"
          >{{ active === "tools" ? "正在自检工具" : "正在探测" }}…</span
        >
        <el-button size="small" @click="cancel">取消</el-button>
      </template>
      <template v-else>
        <el-popconfirm
          v-if="plan.requiresExplicitConsent"
          title="将实际生成媒体并产生费用，继续探测？"
          confirm-button-text="确认探测"
          cancel-button-text="取消"
          @confirm="run('inference', true)"
        >
          <template #reference
            ><el-button type="primary" size="small" plain
              >探测成员</el-button
            ></template
          >
        </el-popconfirm>
        <el-button
          v-else
          type="primary"
          size="small"
          plain
          @click="run('inference')"
          >探测成员</el-button
        >
        <el-button
          v-if="operation === 'chat'"
          size="small"
          @click="run('tools')"
          >工具自检</el-button
        >
      </template>
    </div>
    <div
      v-for="(result, mode) in results"
      :key="mode"
      class="result"
      role="status"
    >
      <template v-if="result">
        <strong :class="result.success ? 'success' : 'error'"
          >{{ mode === "tools" ? "工具自检" : "成员探测"
          }}{{ result.success ? "通过" : "失败" }}</strong
        >
        · {{ Math.round(result.totalMs) }} ms ·
        {{ new Date(result.testedAt).toLocaleTimeString() }}
        <span v-if="result.detail"> · {{ result.detail }}</span>
      </template>
    </div>
  </section>
</template>

<style scoped>
.candidate-row {
  display: grid;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--el-border-color);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.candidate-info,
.metadata,
.actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.target {
  flex: 1 1 160px;
  min-width: 0;
}
.role {
  color: var(--el-color-primary);
  min-width: 44px;
}
.metadata,
.result {
  color: var(--text-color-secondary);
}
.actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.error {
  color: var(--el-color-danger);
}
.success {
  color: var(--el-color-success);
}
</style>
