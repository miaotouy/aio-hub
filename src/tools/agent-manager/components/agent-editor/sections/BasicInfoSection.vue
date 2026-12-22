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

<script setup lang="ts">
import { inject, computed, type ShallowRef } from "vue";
import AvatarSelector from "@/components/common/AvatarSelector.vue";
import type { AgentAvatarDraft } from "../../../services/agentAvatarDraft";
import { AgentCategoryLabels } from "../../../../../shared/agents/types";
import { useAgentStore } from "../../../stores/agentStore";
import {
  getAgentStorageSubdirectory,
  resolveAgentAvatarPath,
} from "../../../utils/agentAssetUtils";

// 宏示例常量（避免格式化工具添加空格）
const charMacro = "{{char}}";

const editForm = inject<any>("agent-edit-form");
const agent = inject<any>("agent-instance");
const avatarDraft =
  inject<ShallowRef<AgentAvatarDraft | undefined>>("agent-avatar-draft");
const agentStore = useAgentStore();

const avatarAgentId = computed(() =>
  avatarDraft ? avatarDraft.value?.agentId : agent?.id
);
const agentStorageSubdirectory = computed(() =>
  avatarAgentId.value ? getAgentStorageSubdirectory(avatarAgentId.value) : ""
);

const avatarFileDraft = computed(() => {
  const draft = avatarDraft?.value;
  if (!draft) return;
  return {
    stage: (input: string | Blob, extension: string) =>
      draft.stage(input, extension, editForm),
    markRemoval: (filename: string) => draft.markRemoval(filename, editForm),
    preview: draft.preview,
  };
});

const resolveAvatarSrc = (icon: string) => {
  const id = avatarAgentId.value;
  return id ? (resolveAgentAvatarPath({ id, icon }) ?? icon) : icon;
};

// 从所有 agent 中提取的不重复标签列表
const allTags = computed(() => {
  const tagSet = new Set<string>();
  agentStore.agents.forEach((a: any) => {
    a.tags?.forEach((tag: string) => tagSet.add(tag));
  });
  return Array.from(tagSet);
});
</script>

<template>
  <div class="agent-section">
    <el-form-item label="ID/名称" data-setting-id="name">
      <el-input
        v-model="editForm.name"
        data-testid="agent-name-input"
        placeholder="输入智能体名称（用作 ID 和宏替换）"
      />
      <div class="setting-hint">
        此名称将作为宏替换的 ID（如 <code>{{ charMacro }}</code
        >），请使用简洁的名称。
      </div>
    </el-form-item>

    <el-form-item label="显示名称" data-setting-id="displayName">
      <el-input
        v-model="editForm.displayName"
        placeholder="UI 显示名称（可选）"
      />
      <div class="setting-hint">
        在界面上显示的名称。如果不填，则显示上面的 ID/名称。
      </div>
    </el-form-item>

    <el-form-item v-if="editForm.shortId" label="素材库短 ID">
      <code>{{ editForm.shortId }}</code>
    </el-form-item>

    <el-form-item label="配置版本" data-setting-id="agentVersion">
      <el-input v-model="editForm.agentVersion" placeholder="例如 1.0.0" />
      <div class="setting-hint">智能体配置的版本号，用于识别和升级对比。</div>
    </el-form-item>

    <el-form-item label="图标" data-setting-id="icon">
      <AvatarSelector
        v-model="editForm.icon"
        v-model:avatar-history="editForm.avatarHistory"
        :entity-id="avatarAgentId"
        :storage-subdirectory="agentStorageSubdirectory"
        :resolve-avatar-src="resolveAvatarSrc"
        :file-draft="avatarFileDraft"
        :name-for-fallback="editForm.name"
      />
    </el-form-item>

    <el-form-item label="分类" data-setting-id="category">
      <el-select
        v-model="editForm.category"
        placeholder="选择分类（可选）"
        clearable
        style="width: 100%"
      >
        <el-option
          v-for="[value, label] in Object.entries(AgentCategoryLabels)"
          :key="value"
          :label="label"
          :value="value"
        />
      </el-select>
      <div class="setting-hint">用于在侧边栏对智能体进行分组。</div>
    </el-form-item>

    <el-form-item label="标签" data-setting-id="tags">
      <el-select
        v-model="editForm.tags"
        multiple
        filterable
        allow-create
        default-first-option
        placeholder="输入或选择标签"
        style="width: 100%"
        :reserve-keyword="false"
      >
        <el-option
          v-for="tag in allTags"
          :key="tag"
          :label="tag"
          :value="tag"
        />
      </el-select>
      <div class="setting-hint">
        为智能体添加标签，便于筛选和搜索。按 Enter 键创建新标签。
      </div>
    </el-form-item>

    <el-form-item label="描述" data-setting-id="description">
      <el-input
        v-model="editForm.description"
        type="textarea"
        :rows="4"
        placeholder="智能体的简短描述..."
      />
    </el-form-item>
  </div>
</template>

<style scoped>
.setting-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  line-height: 1.4;
  margin-top: 4px;
}

:deep(.el-form-item__label) {
  font-weight: 500;
}
</style>
