<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { collectAgentAsset } from "../services/agentPrivateAssetClient";
import { listLibraryOwners, getLibraryCatalog } from "@/services/imageLibrary";
import { isImageLibrary } from "@/shared/agents/library";
import type { ChatAgent } from "@/shared/agents/types";
import { useAgentStore } from "../stores/agentStore";

const visible = defineModel<boolean>({ required: true });
const props = defineProps<{ assetId: string }>();
const store = useAgentStore();
const errors = createModuleErrorHandler("agent-manager/collect-asset");
const agentId = ref("");
const group = ref("default");
const name = ref("");
const description = ref("");
const loading = ref(false);
const saving = ref(false);
const more = ref<Awaited<ReturnType<typeof listLibraryOwners>>>([]);
const catalog = ref<ChatAgent | null>();
const agent = computed(() =>
  isImageLibrary(agentId.value)
    ? catalog.value
    : store.getAgentById(agentId.value)
);
watch(agentId, async (id) => {
  catalog.value = null;
  if (!isImageLibrary(id)) return;
  try {
    const data = await getLibraryCatalog(id);
    if (id === agentId.value) catalog.value = data;
  } catch (e) {
    errors.error(e, "读取图库失败");
  }
});
const groups = computed(() =>
  [...(agent.value?.assetGroups ?? [])].sort(
    (a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999)
  )
);
const canSave = computed(() =>
  Boolean(
    props.assetId &&
    agent.value &&
    name.value.trim() &&
    (group.value === "default" ||
      groups.value.some((g) => g.id === group.value))
  )
);

watch(groups, (available) => {
  if (
    group.value !== "default" &&
    !available.some((item) => item.id === group.value)
  )
    group.value = "";
});

watch(
  [visible, () => props.assetId],
  async ([open]) => {
    if (!open) return;
    agentId.value = "";
    group.value = "default";
    name.value = "";
    description.value = "";
    loading.value = true;
    try {
      if (!store.agents.length) await store.loadAgents(true);
      more.value = (await listLibraryOwners()).filter((i) =>
        isImageLibrary(i.id)
      );
    } catch (e) {
      errors.error(e, "读取素材库失败");
    } finally {
      loading.value = false;
    }
  },
  { immediate: true }
);

async function save() {
  if (!canSave.value || saving.value) return;
  saving.value = true;
  try {
    const result = await collectAgentAsset({
      agentId: agentId.value,
      assetId: props.assetId,
      group: group.value,
      name: name.value.trim(),
      description: description.value.trim() || undefined,
    });
    customMessage.success(
      result.status === "existing" ? "库中已有这张图片" : "已收进素材库"
    );
    visible.value = false;
    // 与其他窗口的角色更新走同一合并路径，保留本地尚未保存的修改。
    void store.loadAgents(true);
  } catch (error) {
    errors.error(
      error,
      error instanceof Error ? error.message : "收藏失败，请重试"
    );
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <BaseDialog
    v-model="visible"
    title="收进素材库"
    width="440px"
    :loading="loading"
    :before-close="() => !saving"
  >
    <el-form label-width="72px" :disabled="saving" @submit.prevent="save">
      <el-form-item label="素材库" required>
        <el-select
          v-model="agentId"
          filterable
          placeholder="选择角色、用户或公共图库"
          @change="group = 'default'"
        >
          <el-option
            v-for="item in [...more, ...store.sortedAgents]"
            :key="item.id"
            :value="item.id"
            :label="
              [
                item.id.startsWith('profile:') ? '用户' : '',
                item.displayName || item.name,
                item.shortId,
              ]
                .filter(Boolean)
                .join(' · ')
            "
          />
        </el-select>
      </el-form-item>
      <el-form-item label="分组" required>
        <el-select v-model="group" placeholder="请选择分组" :disabled="!agent">
          <el-option label="未分组" value="default" />
          <el-option
            v-for="item in groups"
            :key="item.id"
            :value="item.id"
            :label="item.displayName"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="名称" required>
        <el-input
          v-model="name"
          maxlength="128"
          placeholder="给图片取个名字"
          @keyup.enter="save"
        />
      </el-form-item>
      <el-form-item label="描述">
        <el-input
          v-model="description"
          type="textarea"
          :rows="3"
          placeholder="可选，方便角色查找图片"
        />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="visible = false">取消</el-button>
      <el-button
        type="primary"
        :loading="saving"
        :disabled="!canSave || loading"
        @click="save"
        >收藏</el-button
      >
    </template>
  </BaseDialog>
</template>
