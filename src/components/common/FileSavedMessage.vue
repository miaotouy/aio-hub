<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<script setup lang="ts">
import {
  openPathWithDefaultApp,
  revealInFileManager,
} from "@/platform/modules/opener";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const props = defineProps<{ path: string; label: string }>();
const errors = createModuleErrorHandler("FileSavedMessage");
async function openFile(reveal: boolean) {
  try {
    if (reveal) await revealInFileManager(props.path);
    else await openPathWithDefaultApp(props.path);
  } catch (error) {
    errors.error(
      error,
      reveal ? "无法定位文件，请检查保存位置" : "打开失败，请检查文件和默认应用"
    );
  }
}
</script>

<template>
  <div class="saved-file" :title="path">
    <span>{{ label }}</span>
    <strong dir="auto">{{ path.split(/[\\/]/).pop() }}</strong>
    <div class="actions">
      <button type="button" @click.stop="openFile(true)">在文件夹中显示</button>
      <button type="button" @click.stop="openFile(false)">打开</button>
    </div>
  </div>
</template>

<style scoped>
.saved-file,
.actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.saved-file {
  flex-wrap: wrap;
}
strong {
  min-width: 0;
  max-width: min(240px, 45vw);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
  color: var(--text-color);
}
button {
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  border: 1px solid transparent;
  border-radius: 5px;
  padding: 2px 8px;
  color: var(--text-color);
  background: color-mix(in srgb, var(--text-color) 9%, transparent);
}
button:last-child {
  background: color-mix(in srgb, var(--el-color-success) 22%, transparent);
}
button:hover,
button:focus-visible {
  border-color: var(--el-color-success);
}
</style>
