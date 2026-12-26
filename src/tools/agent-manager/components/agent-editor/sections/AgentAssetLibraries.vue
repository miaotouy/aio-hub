<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, inject } from "vue";
import { useAgentStore } from "../../../stores/agentStore";
import type { ChatAgent } from "@/shared/agents/types";
import { getMessageText } from "@/shared/chat/message-parts";
import { resolvePresetAsset } from "@/shared/agents/asset-refs";

const draft = inject<ChatAgent>("agent-edit-form")!;
const store = useAgentStore();
const expanded = computed(
  () =>
    draft.toolCallConfig?.toolSettings?.["agent-assets"]?.allLibraries === true
);
const field = computed(() =>
  expanded.value ? "assetListLibraries" : "assetLibraries"
);
const sources = computed(() =>
  store.agents.filter((item) => item.id !== draft.id)
);
const name = (item: ChatAgent) =>
  [item.displayName || item.name, item.shortId].filter(Boolean).join(" · ");
const grants = computed(() =>
  (draft[field.value] ?? []).map((grant) => ({
    grant,
    owner: store.getAgentById(grant.agentId),
  }))
);
const available = computed(() =>
  sources.value.filter(
    (item) => !draft[field.value]?.some((g) => g.agentId === item.id)
  )
);
const pending = computed(() =>
  (draft.presetMessages ?? []).flatMap((message, index) =>
    (message.presetAttachments ?? []).flatMap((ref) => {
      if (!ref.binding || resolvePresetAsset(ref, draft, sources.value))
        return [];
      const owner =
        ref.binding.agentId === draft.id
          ? draft
          : store.getAgentById(ref.binding.agentId);
      const label = owner
        ? name(owner)
        : [ref.binding.name, ref.binding.shortId].filter(Boolean).join(" · ") ||
          "来源角色缺失";
      const found = owner?.assets?.some(
        (item) => item.entryId === ref.binding?.entryId
      );
      return [
        `${message.name || `预设 ${index + 1}`}：${label} / ${ref.assetId}（${found ? "待授权" : "请重选附件"}）`,
      ];
    })
  )
);
const unresolvedAddresses = computed(() => {
  const fields = [
    draft.description,
    draft.visualGuideline,
    ...(draft.greetings ?? []).map((item) => item.content),
    ...(draft.presetMessages ?? []).map(getMessageText),
  ];
  const missing = new Set<string>();
  for (const field of fields) {
    if (!field?.includes("agent-asset://")) continue;
    for (const [, unknownCode, missingCode] of field.matchAll(
      /agent-asset:\/\/(?:unbound~([a-z0-9]{8})|([a-z0-9]{8})~[^/]+)\//g
    ))
      missing.add(unknownCode || missingCode);
  }
  return [...missing].join("、");
});
function add(agentId: string) {
  if (!available.value.some((item) => item.id === agentId)) return;
  (draft[field.value] ??= []).push({ agentId, groupIds: [] });
}
function remove(agentId: string) {
  draft[field.value] = draft[field.value]?.filter(
    (grant) => grant.agentId !== agentId
  );
}
</script>
<template>
  <div data-setting-id="assetLibraries" class="library-settings">
    <div class="library-title">
      {{ expanded ? "常用角色素材清单" : "引用其他角色的素材" }}
    </div>
    <div v-if="expanded" class="library-hint">
      素材宏会列出勾选的分组。其他素材可由角色按需查询。
    </div>
    <div v-else class="library-hint">
      选择允许本角色读取的分组。预设附件和工具调用可以把这些素材发给模型。
    </div>
    <el-select
      :model-value="null"
      placeholder="按角色名或短 ID 添加素材库"
      aria-label="添加素材库"
      filterable
      @change="add"
    >
      <el-option
        v-for="item in available"
        :key="item.id"
        :value="item.id"
        :label="name(item)"
      />
    </el-select>
    <div
      v-for="{ owner, grant } in grants"
      :key="grant.agentId"
      class="library-row"
    >
      <div class="library-heading">
        <strong>{{ owner ? name(owner) : "来源角色已移除" }}</strong>
        <el-checkbox
          v-if="owner"
          :model-value="grant.groupIds === undefined"
          @change="grant.groupIds = $event ? undefined : []"
          >全部分组</el-checkbox
        >
        <el-button link type="danger" @click="remove(grant.agentId)"
          >移除</el-button
        >
      </div>
      <el-select
        v-if="owner && grant.groupIds !== undefined"
        v-model="grant.groupIds"
        multiple
        filterable
        placeholder="选择分组"
        :aria-label="`${name(owner)} 的素材分组`"
      >
        <el-option label="未分组" value="default" />
        <el-option
          v-for="group in owner.assetGroups"
          :key="group.id"
          :label="group.displayName || group.id"
          :value="group.id"
        />
      </el-select>
    </div>
    <div v-if="pending.length || unresolvedAddresses" class="pending-assets">
      <div v-if="unresolvedAddresses">
        素材库
        {{ unresolvedAddresses }} 待绑定，请把正文中的地址换成本机素材地址。
      </div>
      <div v-for="(label, index) in pending" :key="index">{{ label }}</div>
    </div>
  </div>
</template>
<style scoped>
.library-settings {
  display: grid;
  gap: 10px;
  margin-bottom: 24px;
}
.library-title {
  font-size: 16px;
  font-weight: bold;
}
.library-hint,
.pending-assets {
  font-size: 12px;
  color: var(--text-color-secondary);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.pending-assets {
  color: var(--el-color-warning);
}
.library-row {
  display: grid;
  gap: 6px;
  border-bottom: 1px solid var(--border-color);
  padding-bottom: 10px;
}
.library-heading {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
  font-size: 13px;
}
.library-heading strong {
  margin-right: auto;
  overflow-wrap: anywhere;
}
</style>
