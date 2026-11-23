<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { InfoFilled } from "@element-plus/icons-vue";
</script>

<template>
  <el-tooltip placement="top" :show-after="200">
    <template #content>
      <div class="parallel-help">
        <div>
          开启：同一轮的多个工具调用一起发起。需要审批的请求可一起查看、批量处理。
        </div>
        <div>关闭：按顺序逐个执行。前一项等待审批时，后一项也会等待。</div>
        <div>更改从下一批调用起生效，审批规则保持原样。</div>
      </div>
    </template>
    <span class="parallel-label" tabindex="0"
      >并行执行 <el-icon :size="14"><InfoFilled /></el-icon
    ></span>
  </el-tooltip>
</template>

<style scoped>
.parallel-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: help;
}
.parallel-help {
  display: grid;
  gap: 4px;
  max-width: min(30em, 80vw);
  white-space: normal;
}
</style>
