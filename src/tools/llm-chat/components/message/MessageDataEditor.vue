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
  <BaseDialog
    v-model="showDialog"
    title="消息数据编辑器 (高级)"
    width="80vw"
    height="80vh"
    :destroy-on-close="true"
    :before-close="() => !isSaving"
    @close="handleClose"
  >
    <div class="data-editor-container">
      <div class="header-actions">
        <div class="left-info">
          <el-tag size="small" type="info" effect="plain">JSON</el-tag>
          <span v-if="messageId" class="id-hint">ID: {{ messageId }}</span>
        </div>
        <div class="right-buttons">
          <el-button :icon="Copy" size="small" @click="handleCopy">
            复制 JSON
          </el-button>
        </div>
      </div>
      <RichCodeEditor
        ref="editorRef"
        :model-value="jsonData"
        class="data-source-editor"
        language="json"
        editor-type="codemirror"
        :read-only="isSaving"
        @update:model-value="(value) => { if (!isSaving) jsonData = value; }"
      />
      <div v-if="parseError" class="error-message">
        <p>JSON 解析失败:</p>
        <pre>{{ parseError }}</pre>
      </div>
    </div>

    <template #footer>
      <div class="footer-actions">
        <el-button :disabled="isSaving" @click="handleClose">取消</el-button>
        <el-button
          :disabled="isSaving || !canSaveToBranch"
          @click="handleSave(true)"
          >保存到分支</el-button
        >
        <el-button type="primary" :loading="isSaving" @click="handleSave(false)"
          >保存</el-button
        >
      </div>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { normalizeMessageNodeContent } from "../../../../shared/chat/content";
import { ref, watch, computed, nextTick } from "vue";
import { ElButton, ElTag } from "element-plus";
import { Copy } from "lucide-vue-next";
import { useClipboard } from "@vueuse/core";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import BaseDialog from "@/components/common/BaseDialog.vue";
import RichCodeEditor from "@/components/common/RichCodeEditor.vue";
import { useLlmChatStore } from "../../stores/llmChatStore";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import type { ChatSessionDetail } from "../../../../shared/chat/session";
import { createMessageEditAttempt } from "../../utils/messageEditAttempt";

const errorHandler = createModuleErrorHandler("LlmChat/MessageDataEditor");

const props = defineProps<{
  modelValue: boolean;
  messageId: string | null;
  /** 消息所属会话；为空时回退当前选中会话 */
  sessionDetail?: ChatSessionDetail | null;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
}>();

const store = useLlmChatStore();
const scopedSession = computed(
  () => props.sessionDetail ?? store.currentSessionDetail
);
const { copy } = useClipboard();
const editorRef = ref<InstanceType<typeof RichCodeEditor> | null>(null);

const jsonData = ref("");
const originalNodeData = ref<Partial<ChatMessageNode> | null>(null);
const parseError = ref<string | null>(null);
const isSaving = ref(false);
let editAttempt = createMessageEditAttempt();
let submitted = false;
const canSaveToBranch = computed(() => !!originalNodeData.value?.parentId);

const showDialog = computed({
  get: () => props.modelValue,
  set: (val) => emit("update:modelValue", val),
});

watch(
  () => props.modelValue,
  (isOpening) => {
    if (isOpening && props.messageId) {
      editAttempt = createMessageEditAttempt();
      submitted = false;
      const session = scopedSession.value;
      if (session && session.nodes && session.nodes[props.messageId]) {
        const node = session.nodes[props.messageId];
        // 保存原始数据用于比较
        originalNodeData.value = JSON.parse(JSON.stringify(node));
        // 使用 JSON.stringify 格式化输出
        jsonData.value = JSON.stringify(node, null, 2);
        parseError.value = null;

        // 自动聚焦
        nextTick(() => {
          editorRef.value?.focusEditor();
        });
      } else {
        errorHandler.error(null, "无法加载消息数据，节点可能已被删除。", {
          messageId: props.messageId,
        });
        handleClose();
      }
    }
  },
  // 树图入口使用 v-if 按需挂载，组件创建时 modelValue 已为 true，
  // 必须立即执行一次才能完成数据填充
  { immediate: true }
);

const handleSave = async (saveToBranch = false) => {
  if (isSaving.value) return;
  parseError.value = null;
  let parsedData: Partial<ChatMessageNode>;

  try {
    parsedData = JSON.parse(jsonData.value);
    if (
      !parsedData ||
      Array.isArray(parsedData) ||
      typeof parsedData !== "object" ||
      !("content" in parsedData)
    ) {
      throw new Error("消息数据需包含 content 字段");
    }
    normalizeMessageNodeContent(parsedData as ChatMessageNode);
  } catch (error) {
    parseError.value = (error as Error).message;
    errorHandler.error(error, "JSON 格式错误，请检查后再保存。");
    return;
  }

  if (!props.messageId || !originalNodeData.value) {
    errorHandler.error("内部错误：缺少消息 ID 或原始数据。");
    return;
  }

  // 比较数据是否有变化
  // 创建一个用于比较的副本，移除由 updateNodeData 自动处理的字段
  const originalComparable = { ...originalNodeData.value };
  delete (originalComparable as any).id;
  delete (originalComparable as any).parentId;
  delete (originalComparable as any).childrenIds;
  delete (originalComparable as any).updatedAt;

  const newComparable = { ...parsedData };
  delete (newComparable as any).id;
  delete (newComparable as any).parentId;
  delete (newComparable as any).childrenIds;
  delete (newComparable as any).updatedAt;

  // A previous submission may already have changed the stored node.
  if (
    !submitted &&
    JSON.stringify(originalComparable) === JSON.stringify(newComparable)
  ) {
    customMessage.info("未检测到数据更改。");
    handleClose();
    return;
  }

  isSaving.value = true;
  try {
    const sessionId = scopedSession.value?.id ?? null;
    const operation = editAttempt(
      saveToBranch,
      sessionId,
      props.messageId,
      parsedData
    );
    submitted = true;
    if (saveToBranch) {
      await store.createBranchFromEdit(
        props.messageId,
        parsedData.content!,
        parsedData.attachments,
        sessionId,
        parsedData,
        undefined,
        operation
      );
    } else {
      await store.updateNodeData(
        props.messageId,
        parsedData,
        sessionId,
        operation
      );
    }
    customMessage.success(
      saveToBranch ? "已保存到新分支。" : "消息数据已更新。"
    );
    handleClose();
  } catch (error) {
    errorHandler.error(error, "保存失败");
  } finally {
    isSaving.value = false;
  }
};

const handleCopy = async () => {
  try {
    await copy(jsonData.value);
    customMessage.success("已复制到剪贴板");
  } catch (error) {
    errorHandler.error(error, "复制失败");
  }
};

const handleClose = () => {
  emit("update:modelValue", false);
};
</script>

<style scoped>
.data-editor-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  gap: 8px;
}

.data-source-editor {
  flex: 1;
  min-height: 0;
  height: auto;
}

.header-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 4px;
}

.left-info {
  display: flex;
  align-items: center;
  gap: 12px;
}

.id-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  font-family: var(--el-font-family-mono);
}

.error-message {
  padding: 10px;
  background-color: color-mix(in srgb, var(--el-color-danger) 12%, transparent);
  color: var(--el-color-danger);
  border: 1px solid color-mix(in srgb, var(--el-color-danger) 30%, transparent);
  border-radius: 4px;
  font-size: 14px;
}

.error-message pre {
  margin-top: 5px;
  white-space: pre-wrap;
  word-break: break-all;
}

.footer-actions {
  display: flex;
  justify-content: flex-end;
  width: 100%;
}
</style>
