<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import {
  BookmarkPlus,
  Download,
  FolderOpen,
  MessageSquare,
  MoreHorizontal,
  Workflow,
} from "lucide-vue-next";
import { llmChatService } from "@/tools/llm-chat/services/llmChatService";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { Asset } from "@/types/asset-management";

const props = withDefaults(
  defineProps<{
    assets: Asset[];
    allowCollect?: boolean;
    allowWorkflow?: boolean;
    prompt?: string;
    references?: Asset[];
  }>(),
  { prompt: "", references: () => [] }
);
const emit = defineEmits<{
  collect: [];
  workflow: [];
  download: [];
  "open-directory": [];
}>();
const router = useRouter();
const errorHandler = createModuleErrorHandler(
  "media-generator/result-more-menu"
);
const menu = ref<{ handleClose: () => void }>();
const includePrompt = ref(true);
const includeReferences = ref(false);
const sending = ref(false);
const resultAssets = computed(() => props.assets);
const referenceAssets = computed(() =>
  props.references.filter((asset) => !!asset?.id && !!asset?.path)
);

async function sendToChat() {
  if (sending.value || !resultAssets.value.length) return;
  sending.value = true;
  try {
    const assets = [
      ...new Map(
        [
          ...resultAssets.value,
          ...(includeReferences.value ? referenceAssets.value : []),
        ].map((asset) => [asset.id, asset])
      ).values(),
    ];
    const added = llmChatService.addAssets(assets);
    if (added == null) return;
    const prompt = includePrompt.value ? props.prompt : "";
    if (prompt.trim() && !llmChatService.addContentToInput(prompt)?.success)
      return;
    menu.value?.handleClose();
    await router.push("/llm-chat");
    if (added < assets.length) {
      customMessage.warning(
        `已添加 ${added} 个附件，部分附件已存在或超出数量上限`
      );
    } else {
      customMessage.success("已添加到 Chat 输入框");
    }
  } catch (error) {
    errorHandler.error(error, "发送到 Chat 失败");
  } finally {
    sending.value = false;
  }
}

function sendToWorkflow() {
  menu.value?.handleClose();
  emit("workflow");
}
function collect() {
  menu.value?.handleClose();
  emit("collect");
}
function runFileAction(action: "download" | "open-directory") {
  menu.value?.handleClose();
  if (action === "download") emit("download");
  else emit("open-directory");
}
</script>

<template>
  <el-dropdown
    :persistent="false"
    ref="menu"
    trigger="click"
    placement="bottom-end"
    :hide-on-click="false"
    @click.stop
  >
    <el-button
      :icon="MoreHorizontal"
      circle
      size="small"
      aria-label="更多操作"
    />
    <template #dropdown>
      <el-dropdown-menu>
        <el-dropdown-item
          :icon="MessageSquare"
          :disabled="sending || !resultAssets.length"
          @click="sendToChat"
        >
          发送到 Chat
        </el-dropdown-item>
        <li class="send-options" role="presentation" @click.stop>
          <el-checkbox
            v-model="includePrompt"
            :disabled="sending || !prompt.trim()"
          >
            附带提示词
          </el-checkbox>
          <el-checkbox
            v-model="includeReferences"
            :disabled="sending || !referenceAssets.length"
          >
            附带参考素材
          </el-checkbox>
        </li>
        <el-dropdown-item
          v-if="allowWorkflow"
          :icon="Workflow"
          @click="sendToWorkflow"
          >发送到工作流应用</el-dropdown-item
        >
        <el-dropdown-item
          v-if="allowCollect"
          :icon="BookmarkPlus"
          @click="collect"
          >收进角色库</el-dropdown-item
        >
        <el-dropdown-item
          divided
          :icon="Download"
          :disabled="!resultAssets.length"
          @click="runFileAction('download')"
        >
          下载
        </el-dropdown-item>
        <el-dropdown-item
          :icon="FolderOpen"
          :disabled="!resultAssets.length"
          @click="runFileAction('open-directory')"
        >
          打开文件所在位置
        </el-dropdown-item>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>

<style scoped>
.send-options {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  padding: 0 16px 4px 34px;
}

.send-options .el-checkbox {
  height: 28px;
  margin-right: 0;
}
</style>
