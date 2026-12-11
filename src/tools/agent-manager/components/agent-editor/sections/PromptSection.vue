<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { inject } from "vue";
import AgentPresetEditor from "../../assets/AgentPresetEditor.vue";
import AgentGreetingEditor from "../../assets/AgentGreetingEditor.vue";
defineProps<{ showGreetings: boolean }>();
const editForm = inject<any>("agent-edit-form");
editForm.greetings ??= [];
editForm.presetGroups ??= [];
</script>
<template>
  <div class="prompt-section">
    <section v-show="!showGreetings">
      <el-form-item label="预设显示数量" data-setting-id="displayPresetCount">
        <el-input-number
          v-model="editForm.displayPresetCount"
          :min="0"
          :max="16"
        />
        <p class="form-hint">聊天列表顶部显示的预设消息数量，0 表示隐藏。</p>
      </el-form-item>
      <div data-setting-id="presetMessages">
        <AgentPresetEditor
          v-model="editForm.presetMessages"
          :model-id="editForm.modelId"
          :agent-name="editForm.name"
          :agent="editForm"
          height="auto"
        />
      </div>
    </section>
    <section v-show="showGreetings" data-setting-id="greetings">
      <p class="form-hint">新建会话时插入，多个开局可在聊天中切换分支。</p>
      <AgentGreetingEditor v-model="editForm.greetings" />
    </section>
  </div>
</template>
