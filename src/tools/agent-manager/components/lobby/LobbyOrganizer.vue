<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from "vue";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Pencil,
  PinOff,
  Plus,
  Trash2,
  X,
} from "lucide-vue-next";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import type { ChatAgent } from "@/shared/agents/types";
import {
  moveToGroup,
  removeGroup,
  swap,
  toggleId,
  type LobbyGroup,
  type LobbyPreferences,
} from "../../utils/agentLobby";

const props = defineProps<{
  prefs: LobbyPreferences;
  pinned: Map<string, ChatAgent>;
  moving?: ChatAgent;
  initialTab: "groups" | "pinned";
}>();
const emit = defineEmits<{
  update: [patch: Partial<LobbyPreferences>];
  close: [];
}>();
const tab = ref(props.initialTab);
const name = ref("");
const editing = ref("");
const current = computed(
  () =>
    props.prefs.groups.find(
      (g) => props.moving && g.agentIds.includes(props.moving.id)
    )?.id ?? "ungrouped"
);
const rows = computed(() =>
  tab.value === "pinned"
    ? Array.from(props.pinned.values(), (a) => ({
        id: a.id,
        name: a.displayName || a.name,
      }))
    : props.prefs.groups
);
function edit(group?: Pick<LobbyGroup, "id" | "name">) {
  name.value = group?.name ?? "";
  editing.value = group?.id ?? "";
}
function move(id: string, groups = props.prefs.groups) {
  if (!props.moving) return;
  emit("update", { groups: moveToGroup(groups, props.moving.id, id) });
  emit("close");
}
function save() {
  const label = name.value.trim();
  if (!label) return;
  const id = editing.value || crypto.randomUUID();
  const groups = editing.value
    ? props.prefs.groups.map((group) =>
        group.id === id ? { ...group, name: label } : group
      )
    : [...props.prefs.groups, { id, name: label, agentIds: [] }];
  if (props.moving) move(id, groups);
  else emit("update", { groups });
  edit();
}
function shift(index: number, step: number) {
  if (tab.value === "groups") {
    emit("update", { groups: swap(props.prefs.groups, index, index + step) });
  } else {
    // 按当前可见的相邻角色交换，保留暂时缺失的 ID。
    const ids = props.prefs.pinnedIds;
    emit("update", {
      pinnedIds: swap(
        ids,
        ids.indexOf(rows.value[index].id),
        ids.indexOf(rows.value[index + step].id)
      ),
    });
  }
}
async function dropGroup(id: string, label: string) {
  try {
    await ElMessageBox.confirm(
      `删除「${label}」后，组内智能体将移回未分组，固定位置保留。`,
      "删除分组",
      {
        lockScroll: false,
        confirmButtonText: "删除分组",
        cancelButtonText: "取消",
        type: "warning",
      }
    );
  } catch {
    return;
  }
  if (editing.value === id) edit();
  emit("update", removeGroup(props.prefs, id));
}
</script>

<template>
  <BaseDialog
    :model-value="true"
    :title="moving ? '移动到分组' : '整理智能体'"
    width="490px"
    max-width="94vw"
    @update:model-value="emit('close')"
  >
    <div class="organizer">
      <div v-if="moving" class="subject">
        {{ moving.displayName || moving.name
        }}{{ pinned.has(moving.id) ? " · 保持固定" : "" }}
      </div>
      <el-segmented
        v-else
        v-model="tab"
        aria-label="整理内容"
        :options="[
          { label: '个人分组', value: 'groups' },
          { label: '已固定', value: 'pinned' },
        ]"
        @change="edit()"
      />
      <form v-if="tab === 'groups'" class="row" @submit.prevent="save">
        <el-input
          v-model="name"
          :placeholder="editing ? '分组名称' : '新分组名称'"
          aria-label="分组名称"
          clearable
        />
        <el-button
          type="primary"
          native-type="submit"
          :icon="editing ? Check : Plus"
          :disabled="!name.trim()"
          >{{ editing ? "保存" : moving ? "新建并移动" : "新建" }}</el-button
        >
        <el-button
          v-if="editing"
          text
          :icon="X"
          aria-label="取消重命名"
          @click="edit()"
        />
      </form>
      <div v-if="moving" class="choices">
        <button
          v-for="group in [
            ...prefs.groups,
            { id: 'ungrouped', name: '未分组' },
          ]"
          :key="group.id"
          type="button"
          :disabled="current === group.id"
          @click="move(group.id)"
        >
          <span>{{ group.name }}</span
          ><Check
            v-if="current === group.id"
            :size="16"
            aria-label="当前分组"
          />
        </button>
      </div>
      <div v-else-if="rows.length" class="ordering">
        <div v-for="(row, index) in rows" :key="row.id" class="row">
          <span class="label" :title="row.name">{{ row.name }}</span>
          <el-button
            text
            :icon="ArrowUp"
            :disabled="index === 0"
            :aria-label="`上移${row.name}`"
            title="上移"
            @click="shift(index, -1)"
          />
          <el-button
            text
            :icon="ArrowDown"
            :disabled="index === rows.length - 1"
            :aria-label="`下移${row.name}`"
            title="下移"
            @click="shift(index, 1)"
          />
          <template v-if="tab === 'groups'">
            <el-button
              text
              :icon="Pencil"
              :aria-label="`重命名${row.name}`"
              title="重命名"
              @click="edit(row)"
            />
            <el-button
              text
              :icon="Trash2"
              :aria-label="`删除分组${row.name}`"
              title="删除分组"
              @click="dropGroup(row.id, row.name)"
            />
          </template>
          <el-button
            v-else
            text
            :icon="PinOff"
            :aria-label="`取消固定${row.name}`"
            title="取消固定"
            @click="
              emit('update', { pinnedIds: toggleId(prefs.pinnedIds, row.id) })
            "
          />
        </div>
      </div>
      <p v-else>
        {{
          tab === "groups"
            ? "新建分组后，在智能体的更多菜单中选择「移动到分组」。"
            : "在智能体的更多菜单中选择「固定到顶部」。"
        }}
      </p>
    </div>
    <template #footer
      ><el-button @click="emit('close')">{{
        moving ? "取消" : "完成"
      }}</el-button></template
    >
  </BaseDialog>
</template>
<style scoped>
.organizer {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  color: var(--el-text-color-primary);
}
.subject,
.choices span {
  overflow-wrap: anywhere;
}
.row,
.choices button {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 40px;
}
.row .el-button {
  margin: 0;
}
.row .el-button.is-text {
  padding: 8px;
}
.label {
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.ordering,
.choices {
  max-height: 45vh;
  overflow: auto;
}
.choices button {
  width: 100%;
  padding: 6px 10px;
  justify-content: space-between;
  text-align: left;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
}
.choices button:hover,
.choices button:disabled {
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
  color: var(--el-color-primary);
}
.choices button:disabled {
  cursor: default;
}
</style>
