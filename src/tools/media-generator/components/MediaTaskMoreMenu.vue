<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import {
  Download,
  FolderOpen,
  MessageSquare,
  MoreHorizontal,
} from "lucide-vue-next";
import { llmChatService } from "@/tools/llm-chat/services/llmChatService";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { Asset } from "@/types/asset-management";
import type { MediaTask } from "../types";

const props = defineProps<{ task: MediaTask }>();
const emit = defineEmits<{
  download: [];
  "open-directory": [];
}>();
const router = useRouter();
const errorHandler = createModuleErrorHandler("media-generator/task-more-menu");
const menu = ref<{ handleClose: () => void }>();
const includePrompt = ref(true);
const includeReferences = ref(false);
const sending = ref(false);
const resultAssets = computed(() =>
  props.task.resultAssets?.length
    ? props.task.resultAssets
    : props.task.resultAsset
      ? [props.task.resultAsset]
      : []
);
const referenceAssets = computed<Asset[]>(() => {
  const attachments = props.task.input.params?.inputAttachments;
  return Array.isArray(attachments)
    ? attachments.filter(
        (asset): asset is Asset => !!asset?.id && !!asset?.path
      )
    : [];
});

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
    const prompt = includePrompt.value ? props.task.input.prompt : "";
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

function runFileAction(action: "download" | "open-directory") {
  menu.value?.handleClose();
  if (action === "download") emit("download");
  else emit("open-directory");
}
</script>

<template>
  <el-dropdown
    ref="menu"
    trigger="click"
    placement="bottom-end"
    :hide-on-click="false"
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
            :disabled="sending || !task.input.prompt.trim()"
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
