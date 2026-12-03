<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<template>
  <div class="pipeline-config">
    <el-alert
      title="关于上下文管道"
      type="info"
      :closable="false"
      show-icon
      class="mb-4"
    >
      <p>
        上下文管道 (Context Pipeline)
        是一系列按顺序执行的处理器，用于在向大语言模型（LLM）发送请求之前，构建和准备核心上下文内容。
      </p>
      <p>
        你可以通过拖拽来调整处理器的执行顺序，或通过开关来启用/禁用它们。顺序和状态将自动保存。
      </p>
    </el-alert>

    <el-alert
      v-if="worldbookOrderEffects.length"
      title="世界书处理顺序"
      type="warning"
      :closable="false"
      show-icon
      class="mb-4"
    >
      <p>{{ worldbookOrderEffects.join("。") }}。</p>
      <p>建议顺序为会话加载器 → 世界书处理器 → 注入组装器。</p>
    </el-alert>

    <div v-if="pipelineStore.error" class="settings-error" role="alert">
      <span>{{ pipelineStore.error }}</span>
      <el-button
        v-if="pipelineStore.hasPendingSave"
        :disabled="pipelineStore.saving"
        @click="pipelineStore.retrySave()"
        >重试保存</el-button
      >
      <el-button
        :disabled="pipelineStore.saving"
        @click="pipelineStore.reload()"
        >重新加载</el-button
      >
    </div>
    <div class="card-header">
      <span>处理器列表</span>
      <span
        v-if="pipelineStore.loading || pipelineStore.saving"
        class="save-status"
        role="status"
        >{{ pipelineStore.saving ? "正在保存…" : "正在读取…" }}</span
      >
      <el-button
        type="primary"
        text
        :disabled="!pipelineStore.canEdit"
        @click="handleReset"
        :icon="Refresh"
        plain
      >
        重置为默认
      </el-button>
    </div>

    <div v-if="!draggableProcessors.length" class="empty-state">
      <el-empty
        :description="
          pipelineStore.loading ? '正在读取处理器…' : '暂时没有可用的处理器'
        "
      />
    </div>

    <VueDraggableNext
      v-else
      v-model="draggableProcessors"
      item-key="id"
      handle=".drag-handle"
      ghost-class="drag-ghost"
      drag-class="drag-active"
      chosen-class="drag-chosen"
      :disabled="!pipelineStore.canEdit"
      :force-fallback="true"
      :fallback-tolerance="3"
      :fallback-on-body="true"
      :animation="200"
      @start="onDragStart"
      @end="onDragEnd"
      class="processor-list"
    >
      <div
        v-for="processor in draggableProcessors"
        :key="processor.id"
        class="processor-item"
      >
        <div class="drag-handle">
          <el-icon><Rank /></el-icon>
        </div>
        <div class="processor-info">
          <div class="processor-name">{{ processor.name }}</div>
          <div class="processor-description">
            {{ processor.description }}
          </div>
          <div
            v-if="
              processor.id === BUILTIN_CONTEXT_PROCESSORS.vcpContextProcessor.id
            "
            class="processor-description"
          >
            <p>
              此开关控制请求前的记忆处理。连接器需连接分布式端点、开启工具桥接，并加载
              AIOContextBridge。当前使用 VCP
              工具通道时会跳过本地桥，交由服务端处理。
            </p>
            <p>
              检索参数沿用服务端 RAGDiaryPlugin
              配置；日记本与检索修饰符填在智能体预设中。
            </p>
            <p role="status">{{ vcpMemoryStatus }}</p>
            <el-button
              link
              type="primary"
              @click="router.push('/vcp-connector')"
              >连接与工具桥接设置</el-button
            >
            <el-button link type="primary" @click="showMemoryHelp = true"
              >使用说明</el-button
            >
          </div>
        </div>
        <div class="processor-actions">
          <el-switch
            :model-value="isEnabled(processor.id)"
            @update:model-value="
              (enabled) => toggleProcessor(processor.id, !!enabled)
            "
            :disabled="processor.isCore || !pipelineStore.canEdit"
          />
        </div>
      </div>
    </VueDraggableNext>
    <BaseDialog
      v-model="showMemoryHelp"
      title="VCP 记忆上下文"
      width="600px"
      height="auto"
    >
      <ol class="memory-help">
        <li>在 VCP 服务端安装并启用 AIOContextBridge，然后重启 VCP。</li>
        <li>
          打开 VCP
          连接器，连接模式选择分布式或完整模式并连接；在分布式节点中开启工具桥接，刷新清单。
        </li>
        <li>
          确认桥接工具中包含 AIO
          上下文桥接，在智能体预设中填写日记本或知识库占位符，例如
          <code>《《工作日记本::RiverMemo::Time》》</code>。
        </li>
        <li>
          聊天使用其他模型渠道时，本处理器先调用 VCP
          展开记忆，再发送给对话模型。聊天走 VCP
          工具通道时，记忆处理交由服务端。
        </li>
        <li>
          日记检索参数在 VCP 服务端 RAGDiaryPlugin
          中配置；桥接工具清单声明的设置在对应工具配置中调整。
        </li>
      </ol>
    </BaseDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { useVcpRuntimeStore } from "@/tools/vcp-connector/stores/vcpRuntimeStore";
import { toolCatalog } from "@/services/tool-catalog";
import { VueDraggableNext } from "vue-draggable-next";
import { useContextPipelineStore } from "@/tools/llm-chat/stores/contextPipelineStore";
import {
  ElSwitch,
  ElAlert,
  ElIcon,
  ElEmpty,
  ElButton,
  ElMessageBox,
} from "element-plus";
import { Rank, Refresh } from "@element-plus/icons-vue";
import type { ContextProcessorDescriptor } from "@/shared/chat/pipeline/types";
import { BUILTIN_CONTEXT_PROCESSORS } from "@/shared/chat/pipeline/processor-catalogue";
import { customMessage } from "@/utils/customMessage";

const emit = defineEmits<{
  (e: "change"): void;
}>();

const pipelineStore = useContextPipelineStore();
const router = useRouter();
const vcpRuntime = useVcpRuntimeStore();
const showMemoryHelp = ref(false);
const vcpMemoryStatus = computed(() => {
  if (vcpRuntime.error)
    return `VCP 状态读取失败：${vcpRuntime.error}。请打开连接器重试。`;
  if (!vcpRuntime.snapshot) return "正在读取 VCP 连接状态…";
  if (vcpRuntime.snapshot.endpoints.distributed !== "connected")
    return "请在 VCP 连接器连接分布式端点。";
  const bridge = toolCatalog.snapshot.value.find(
    (tool) => tool.id === "vcp:AIOContextBridge"
  );
  return bridge?.enabled &&
    bridge.methods.some((method) => method.name === "ResolveContext")
    ? "上下文桥已就绪，发送含记忆指令的上下文时调用。"
    : "请开启工具桥接并刷新清单，确认 AIOContextBridge 已启用。";
});

// 创建一个可用于拖拽的本地 ref
const draggableProcessors = ref<ContextProcessorDescriptor[]>([
  ...pipelineStore.processors,
]);

// 用于记录拖拽前的顺序，防止误触
const orderBeforeDrag = ref<string[]>([]);

// 监听后台目录与保存态投影，保持当前列表同步
watch(
  () => pipelineStore.processors,
  (newProcessors) => {
    draggableProcessors.value = [...newProcessors];
  },
  { deep: true }
);

const isEnabled = (processorId: string) => {
  return pipelineStore.enabledProcessorIds.includes(processorId);
};

const worldbookOrderEffects = computed(() => {
  const { sessionLoader, worldbookProcessor, injectionAssembler } =
    BUILTIN_CONTEXT_PROCESSORS;
  const enabledOrder = draggableProcessors.value
    .map((processor) => processor.id)
    .filter(isEnabled);
  const scan = enabledOrder.indexOf(worldbookProcessor.id);
  if (scan === -1) return [];

  const effects: string[] = [];
  const loader = enabledOrder.indexOf(sessionLoader.id);
  if (loader > scan) effects.push("世界书扫描时，会话历史尚未加载");
  const assembler = enabledOrder.indexOf(injectionAssembler.id);
  if (assembler !== -1 && assembler < scan)
    effects.push("组装器执行时，世界书锚点还没有匹配结果");
  return effects;
});

const toggleProcessor = async (processorId: string, enabled: boolean) => {
  if (await pipelineStore.setProcessorEnabled(processorId, enabled))
    emit("change");
};

// 拖拽开始时记录当前顺序
const onDragStart = () => {
  orderBeforeDrag.value = draggableProcessors.value.map(
    (p: ContextProcessorDescriptor) => p.id
  );
};

const onDragEnd = async () => {
  const newOrder = draggableProcessors.value.map(
    (p: ContextProcessorDescriptor) => p.id
  );

  // 检查顺序是否真的发生了变化
  const hasChanged = !orderBeforeDrag.value.every(
    (id, index) => id === newOrder[index]
  );

  if (!hasChanged) {
    // 顺序没有变化，可能只是点击，不执行保存
    return;
  }

  if (await pipelineStore.reorderProcessors(newOrder)) emit("change");
};

const handleReset = async () => {
  try {
    await ElMessageBox.confirm(
      "确定恢复处理器的默认顺序和启用状态吗？",
      "恢复默认设置",
      {
        confirmButtonText: "确定",
        cancelButtonText: "取消",
        type: "warning",
        lockScroll: false,
      }
    );
  } catch {
    return;
  }
  if (await pipelineStore.resetToDefaults()) {
    customMessage.success("已恢复默认设置");
    emit("change");
  }
};
</script>

<style scoped>
.pipeline-config {
  padding: 10px;
}

.settings-error {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
  color: var(--el-color-danger);
}
.save-status {
  margin-left: auto;
  color: var(--text-color-secondary);
  font-size: 12px;
}
.mb-4 {
  margin-bottom: 12px;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-weight: bold;
  padding-bottom: 8px;
}

.processor-list {
  display: flex;
  flex-direction: column;
  /* 移除 gap，改用 margin-bottom 以避免拖拽计算偏移 */
}

.processor-item {
  display: flex;
  align-items: center;
  padding: 12px;
  margin-bottom: 12px; /* 使用 margin 代替 gap */
  border: 1px solid var(--el-border-color-light); /* 回归 1px 边框，避免尺寸跳动 */
  border-radius: 8px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease;
}

/* 最后一个元素不需要 margin-bottom */
.processor-item:last-child {
  margin-bottom: 0;
}

.processor-item:hover {
  border-color: var(--el-color-primary-light-5);
}

/* 拖拽手柄样式 */
.drag-handle {
  cursor: grab;
  margin-right: 12px;
  user-select: none;
  padding: 4px;
  color: var(--el-text-color-placeholder);
  display: flex;
  align-items: center;
  border-radius: 4px;
  transition: color 0.2s ease;
}

.drag-handle:hover {
  color: var(--el-color-primary);
}

.drag-handle:active {
  cursor: grabbing;
}

.processor-info {
  flex-grow: 1;
  min-width: 0;
}

.processor-name {
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.processor-description {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
  line-height: 1.4;
}

.processor-actions {
  margin-left: 16px;
  flex-shrink: 0;
}

/* 拖拽占位符样式 - 主题色描边 */
.drag-ghost {
  opacity: 1;
  border: 1px dashed var(--el-color-primary);
}

/* 隐藏占位符内部的所有内容，只保留边框和背景 */
.drag-ghost > * {
  opacity: 0;
  visibility: hidden;
}

/* 被选中拖拽项样式 */
.drag-chosen {
  border-color: var(--el-color-primary);
}

/* 正在拖拽的项样式 */
.drag-active {
  opacity: 0.95;
  border: 1px solid var(--el-color-primary);
  background-color: var(--card-bg);
  box-shadow: 0 4px 12px rgba(var(--el-color-primary-rgb), 0.3);
  z-index: 9999;
  cursor: grabbing;
  /* 关键：禁用过渡，防止拖拽时的延迟和偏移感 */
  transition: none;
}

.empty-state {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 150px;
}
</style>
