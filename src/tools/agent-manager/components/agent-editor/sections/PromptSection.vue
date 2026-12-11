<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { inject } from "vue";
import AgentPresetEditor from "../../assets/AgentPresetEditor.vue";
import AgentGreetingEditor from "../../assets/AgentGreetingEditor.vue";
const editForm = inject<any>("agent-edit-form");
editForm.greetings ??= [];
editForm.presetGroups ??= [];
</script>
<template>
  <div class="prompt-section">
    <section data-setting-id="presetMessages">
      <h3>预设消息</h3>
      <AgentPresetEditor
        v-model="editForm.presetMessages"
        :model-id="editForm.modelId"
        :agent-name="editForm.name"
        :agent="editForm"
        height="auto"
      />
    </section>
    <section data-setting-id="greetings">
      <h3>开局消息</h3>
      <p class="form-hint">新建会话时插入，多个开局可在聊天中切换分支。</p>
      <AgentGreetingEditor v-model="editForm.greetings" />
    </section>
    <el-form-item label="预设显示数量" data-setting-id="displayPresetCount"
      ><el-input-number
        v-model="editForm.displayPresetCount"
        :min="0"
        :max="16"
      />
      <p class="form-hint">
        聊天列表顶部显示的预设消息数量，0 表示隐藏。
      </p></el-form-item
    >
  </div>
</template>
<style scoped>
.prompt-section {
  display: flex;
  flex-direction: column;
  gap: 28px;
  min-width: 0;
}
h3 {
  margin: 0 0 12px;
  font-size: 15px;
}
</style>
