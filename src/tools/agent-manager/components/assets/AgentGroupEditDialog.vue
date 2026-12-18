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
import { ref, watch } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import type { AssetGroup } from "../../../../shared/agents/types";

interface Props {
  modelValue: boolean;
  group: AssetGroup | null; // null = 创建模式
  groups: AssetGroup[];
}

const props = defineProps<Props>();
const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "save", form: Omit<AssetGroup, "sortOrder">, isEdit: boolean): void;
}>();

const templates = [
  {
    id: "stickers",
    displayName: "表情包",
    icon: "🤣",
    description: "聊天时用来表达情绪和反应的贴图。",
  },
  {
    id: "portraits",
    displayName: "角色立绘",
    icon: "🧍",
    description: "角色在不同服装、姿势和表情下的立绘。",
  },
  {
    id: "scenes",
    displayName: "场景图",
    icon: "🏞️",
    description: "展示故事地点、时间和环境的背景图。",
  },
  {
    id: "bgm",
    displayName: "背景音乐",
    icon: "🎵",
    description: "配合场景和情绪播放的背景音乐。",
  },
  {
    id: "voices",
    displayName: "角色语音",
    icon: "🎙️",
    description: "角色的问候、台词和语音回应。",
  },
  {
    id: "sfx",
    displayName: "音效",
    icon: "🔊",
    description: "脚步、敲门、风雨等动作和环境音效。",
  },
];

const initialForm = () => ({
  id: props.group?.id ?? "",
  displayName: props.group?.displayName ?? "",
  description: props.group?.description ?? "",
  icon: props.group?.icon || "📁",
});

const form = ref(initialForm());
watch([() => props.modelValue, () => props.group], ([visible]) => {
  if (visible) form.value = initialForm();
});

const applyTemplate = (template: (typeof templates)[number]) => {
  let { id, displayName } = template;
  let index = 1;
  while (
    props.groups.some((g) => g.id === id || g.displayName === displayName)
  ) {
    index++;
    id = `${template.id}-${index}`;
    displayName = `${template.displayName} ${index}`;
  }
  form.value = { ...template, id, displayName };
};

const handleSave = () => {
  emit("save", { ...form.value }, !!props.group);
};
</script>

<template>
  <BaseDialog
    :model-value="modelValue"
    @update:model-value="emit('update:modelValue', $event)"
    :title="group ? '编辑分组' : '创建分组'"
    :width="group ? '400px' : '460px'"
  >
    <el-form :model="form" label-width="80px" @submit.prevent="handleSave">
      <el-form-item v-if="!group" label="模板">
        <div class="group-templates">
          <el-button
            v-for="template in templates"
            :key="template.id"
            @click="applyTemplate(template)"
          >
            {{ template.icon }} {{ template.displayName }}
          </el-button>
        </div>
      </el-form-item>
      <el-form-item label="ID" required>
        <el-input
          v-model="form.id"
          placeholder="分组唯一标识 (英文)"
          :disabled="!!group"
        />
        <div class="form-tip" v-if="!group">
          创建后 ID 不可修改，只能包含字母、数字、下划线和连字符
        </div>
      </el-form-item>
      <el-form-item label="名称" required>
        <el-input v-model="form.displayName" placeholder="显示名称" />
      </el-form-item>
      <el-form-item label="图标">
        <el-input
          v-model="form.icon"
          placeholder="Emoji 或图标字符"
          style="width: 100px"
        />
      </el-form-item>
      <el-form-item label="描述">
        <el-input
          v-model="form.description"
          type="textarea"
          :rows="2"
          placeholder="分组描述（可选）"
        />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">取消</el-button>
      <el-button type="primary" @click="handleSave">保存</el-button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.group-templates {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  width: 100%;
}

.group-templates .el-button {
  margin: 0;
  padding-inline: 4px;
}

.form-tip {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
  line-height: 1.4;
}
</style>
