<template>
  <div class="repo-tags">
    <div class="tag-toolbar">
      <el-select
        v-if="remotes.length"
        v-model="remoteName"
        aria-label="标签推送目标"
        size="small"
        class="tag-remote"
        :disabled="!!pushing"
      >
        <template #prefix><Cloud :size="14" /></template>
        <el-option
          v-for="remote in remotes"
          :key="remote.name"
          :label="remote.name"
          :value="remote.name"
        />
      </el-select>
      <el-button
        v-if="remoteName"
        link
        size="small"
        aria-label="刷新远端标签"
        title="刷新远端标签"
        :disabled="loading || !!pushing"
        @click="refresh"
      >
        <RefreshCw :size="14" :class="{ 'is-loading': loading }" />
      </el-button>
      <el-input
        v-model="query"
        size="small"
        placeholder="搜索标签"
        clearable
        :prefix-icon="Search"
        class="tag-search"
      />
      <el-select
        v-model="filter"
        size="small"
        aria-label="标签状态"
        class="tag-filter"
        :disabled="!remoteRefs"
      >
        <el-option value="all" :label="`全部 (${rows.length})`" />
        <el-option
          v-for="state in filters"
          :key="state"
          :label="`${labels[state]} (${rows.filter((row) => row.state === state).length})`"
          :value="state"
        />
      </el-select>
    </div>
    <div v-if="!remoteName" class="tag-note">请先为此仓库配置远程地址。</div>
    <div v-else-if="loading" class="tag-note" role="status">
      正在查询 {{ remoteName }} 的标签…
    </div>
    <div v-else-if="!remoteRefs" class="tag-note warning" role="status">
      远端状态未确认，请检查远程配置、网络和访问权限。
      <el-button link size="small" type="primary" @click="refresh"
        >重试</el-button
      >
    </div>
    <div v-if="!visibleRows.length" class="tag-empty">
      {{
        rows.length ? "无匹配的标签" : pushOnly ? "暂无本地标签" : "暂无标签"
      }}
    </div>
    <div v-else class="tag-list">
      <div v-for="row in visibleRows" :key="row.name" class="tag-item">
        <div class="tag-info">
          <div class="tag-title">
            <span class="tag-name" :title="row.name">{{ row.name }}</span>
            <code v-if="row.local" :title="row.local.hash">{{
              row.local.hash.slice(0, 7)
            }}</code>
          </div>
          <div
            v-if="
              row.local?.message?.trim() &&
              row.local.message.trim() !== row.name
            "
            class="tag-msg"
            :title="row.local.message"
          >
            {{ row.local.message }}
          </div>
        </div>
        <span
          v-if="remoteName && !loading"
          class="tag-state"
          :class="row.state"
          :title="
            row.state === 'conflict'
              ? `本地和 ${remoteName} 的同名标签指向不同对象`
              : remoteName
          "
          >{{ labels[row.state] }}</span
        >
        <el-button
          v-if="
            remoteName &&
            !loading &&
            (row.state === 'local' || row.state === 'unknown')
          "
          link
          size="small"
          type="primary"
          :loading="pushing === row.name"
          :disabled="!!pushing"
          :aria-label="`推送 ${row.name} 到 ${remoteName}`"
          @click="confirmPush(row.name)"
        >
          <ArrowUp :size="13" />推送
        </el-button>
        <el-button
          v-if="row.local && !pushOnly"
          class="delete-tag"
          link
          size="small"
          type="danger"
          title="删除本地标签"
          :aria-label="`删除本地标签 ${row.name}`"
          :disabled="!!pushing"
          @click="emit('delete', row.name)"
        >
          <Trash2 :size="14" />
        </el-button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { ArrowUp, Cloud, RefreshCw, Search, Trash2 } from "lucide-vue-next";
import { ElMessageBox } from "element-plus";
import { invoke } from "@/platform/native/core";
import { lastTagPush, pushTag } from "../composables/useGitOverview";
import { errorHandler } from "../composables/useGitCommitterErrorHandler";
import type { GitRemoteConfig, GitTagItem } from "../types";

const props = defineProps<{
  repoPath: string;
  tags: GitTagItem[];
  remotes: GitRemoteConfig[];
  pushOnly?: boolean;
}>();
const emit = defineEmits<{ delete: [name: string] }>();
const labels = {
  local: "仅本地",
  synced: "已同步",
  conflict: "同名冲突",
  remote: "仅远端",
  unknown: "未确认",
};
type TagState = keyof typeof labels;
const filters: TagState[] = ["local", "synced", "conflict"];
if (!props.pushOnly) filters.push("remote");
const query = ref("");
const filter = ref<TagState | "all">("all");
const remoteName = ref("");
const remoteRefs = shallowRef<Map<string, string> | null>(null);
const loading = ref(false);
const pushing = ref("");
const revision = ref(0);
const refresh = () => revision.value++;
defineExpose({ refresh });

watch(
  () => props.remotes,
  (remotes) => {
    const names = remotes.map((remote) => remote.name);
    if (!names.includes(remoteName.value))
      remoteName.value = names.includes("origin") ? "origin" : names[0] || "";
  },
  { immediate: true }
);

watch(lastTagPush, (push) => {
  if (push?.repoPath === props.repoPath && push.remoteName === remoteName.value)
    refresh();
});

watch(
  [
    () => props.repoPath,
    remoteName,
    () => props.remotes.find((r) => r.name === remoteName.value)?.pushUrl,
    revision,
  ],
  async ([path, remote], _, onCleanup) => {
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    remoteRefs.value = null;
    loading.value = !!remote;
    if (!remote) {
      filter.value = "all";
      return;
    }
    const refs = await errorHandler.wrapAsync(
      () =>
        invoke<Record<string, string>>("git_get_remote_tags", {
          path,
          remoteName: remote,
        }),
      { showToUser: false }
    );
    if (stale) return;
    if (refs) remoteRefs.value = new Map(Object.entries(refs));
    else filter.value = "all";
    loading.value = false;
  },
  { immediate: true }
);

const rows = computed(() => {
  const refs = remoteRefs.value;
  const items: { name: string; local?: GitTagItem; state: TagState }[] =
    props.tags.map((local) => {
      const oid = refs?.get(local.name);
      const state = !refs
        ? "unknown"
        : !oid
          ? "local"
          : oid === local.objectId
            ? "synced"
            : "conflict";
      return { name: local.name, local, state };
    });
  if (refs && !props.pushOnly) {
    const localNames = new Set(props.tags.map((t) => t.name));
    for (const name of refs.keys()) {
      if (!localNames.has(name)) items.push({ name, state: "remote" });
    }
    items.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  }
  if (props.pushOnly) {
    items.sort(
      (a, b) => Number(b.state === "local") - Number(a.state === "local")
    );
  }
  return items;
});
const visibleRows = computed(() => {
  const keyword = query.value.trim().toLowerCase();
  return rows.value.filter(
    (row) =>
      (filter.value === "all" || row.state === filter.value) &&
      (!keyword ||
        row.name.toLowerCase().includes(keyword) ||
        row.local?.message?.toLowerCase().includes(keyword))
  );
});

async function confirmPush(name: string) {
  if (pushing.value) return;
  const path = props.repoPath;
  const remote = remoteName.value;
  const confirmed = await ElMessageBox.confirm(
    `将标签「${name}」推送到 ${remote}？`,
    "推送标签",
    {
      confirmButtonText: "推送",
      cancelButtonText: "取消",
      lockScroll: false,
    }
  ).catch(() => false);
  if (!confirmed) return;
  pushing.value = name;
  try {
    if (!(await pushTag(path, name, remote))) refresh();
  } finally {
    pushing.value = "";
  }
}
</script>

<style scoped>
.repo-tags,
.tag-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.tag-toolbar,
.tag-item,
.tag-title {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tag-toolbar {
  flex-wrap: wrap;
}
.tag-remote {
  width: 108px;
}
.tag-filter {
  width: 116px;
}
.tag-search {
  flex: 1;
  min-width: 100px;
}
.tag-list {
  max-height: 320px;
  overflow-y: auto;
  padding-right: 4px;
}
.tag-item {
  min-height: 38px;
  box-sizing: border-box;
  padding: 7px 10px;
  border-radius: 6px;
  background: var(--input-bg);
  font-size: 12px;
}
.tag-item:hover {
  background: color-mix(in srgb, var(--el-color-primary) 8%, var(--input-bg));
}
.tag-info {
  flex: 1;
  min-width: 0;
}
.tag-name,
.tag-msg {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tag-name {
  font-weight: 500;
  color: var(--el-text-color-primary);
}
.tag-msg,
code,
.tag-empty,
.tag-state,
.tag-note {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.tag-msg {
  margin-top: 3px;
}
.tag-empty {
  text-align: center;
  padding: 24px 0;
}
.tag-state {
  white-space: nowrap;
}
.synced {
  color: var(--el-color-success);
}
.local {
  color: var(--el-text-color-regular);
}
.conflict,
.warning {
  color: var(--el-color-warning);
}
.delete-tag {
  margin-left: 0;
}
</style>
