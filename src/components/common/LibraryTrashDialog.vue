<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { Search } from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { useImageViewer } from "@/composables/useImageViewer";
import { convertFileSrc } from "@/platform/native/core";
import { readFile } from "@/platform/native/fs";
import { join } from "@/platform/native/path";
import {
  addMaterial,
  getLibraryCatalog,
  listLibraryOwners,
  listenImageLibraryChanges,
  listTrash,
  processTrash,
} from "@/services/imageLibrary";
import {
  imageLibraryDirectory,
  isImageLibrary,
  PUBLIC_LIBRARY,
  trashItemName,
  type RestoreSelection,
  type TrashBatch,
  type TrashItem,
} from "@/shared/agents/library";
import { getAgentPrivateAssetPath } from "@/tools/agent-manager/services/agentPrivateAssetClient";
import { getAppConfigDir } from "@/utils/appPath";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { formatBytes } from "@/utils/fileUtils";

const props = defineProps<{ library: string; batchId?: string }>();
const emit = defineEmits<{ close: [] }>();
const errors = createModuleErrorHandler("LibraryTrash");
const viewer = useImageViewer();
const scope = ref<"current" | "all">("current");
const search = ref("");
const batches = shallowRef<TrashBatch[]>([]);
const focusedBatch = ref("");
const focusedItem = ref("");
const selected = ref(new Set<string>());
const thumbs = shallowRef<Record<string, string>>({});
const reading = ref(false);
const busy = ref(false);
const loadingError = ref("");
const operationErrors = ref<string[]>([]);
const recoveryOptions = ref(false);
const destinationOptions = ref(false);
const catalog = shallowRef<Awaited<ReturnType<typeof getLibraryCatalog>>>();
const destinations = shallowRef<Awaited<ReturnType<typeof listLibraryOwners>>>(
  []
);
const groups = computed(() => catalog.value?.assetGroups ?? []);
const restoreGroup = ref<string>();
const restoreName = ref("");
const saveTo = ref(PUBLIC_LIBRARY);
const compare = shallowRef<{ before?: string; after?: string }>();
const catalogFailed = ref(false);
const lookupLibrary = computed(() =>
  scope.value === "current" ? props.library : undefined
);
const dateTime = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "short",
});

const visibleBatches = computed(() => {
  const query = search.value.trim().toLowerCase();
  if (!query) return batches.value;
  return batches.value.filter((batch) =>
    batch.items.some((item) =>
      trashItemName(item).toLowerCase().includes(query)
    )
  );
});
const totalBytes = computed(() => {
  const assets = new Map<string, number>();
  for (const batch of batches.value) {
    for (const { asset } of batch.items) {
      if (asset) assets.set(`${batch.library}/${asset.path}`, asset.size ?? 0);
    }
  }
  return [...assets.values()].reduce((total, size) => total + size, 0);
});
const activeBatch = computed(
  () =>
    visibleBatches.value.find(({ id }) => id === focusedBatch.value) ??
    visibleBatches.value[0]
);
const activeItems = computed(() => {
  const query = search.value.trim().toLowerCase();
  return (activeBatch.value?.items ?? []).filter(
    (item) => !query || trashItemName(item).toLowerCase().includes(query)
  );
});
const item = computed(
  () =>
    activeItems.value.find(({ id }) => id === focusedItem.value) ??
    activeItems.value[0]
);
const daysLeft = computed(() =>
  activeBatch.value
    ? Math.max(
        0,
        Math.ceil((activeBatch.value.expires - Date.now()) / 86400000)
      )
    : 0
);

let request = 0;
let disposed = false;
let unlisten: (() => void) | undefined;
async function load() {
  const version = ++request;
  reading.value = true;
  try {
    const data = await listTrash(lookupLibrary.value);
    if (!disposed && version === request) {
      batches.value = data;
      loadingError.value = "";
      const live = new Set(
        data.flatMap((batch) => batch.items.map(({ id }) => id))
      );
      selected.value = new Set(
        [...selected.value].filter((id) => live.has(id))
      );
    }
  } catch (error) {
    if (!disposed && version === request)
      loadingError.value = "最近删除加载失败";
    errors.handle(error, { showToUser: false });
  } finally {
    if (!disposed && version === request) reading.value = false;
  }
}
watch(
  () => [props.library, props.batchId],
  () => {
    scope.value = "current";
    focusedBatch.value = props.batchId ?? "";
    search.value = "";
    selected.value.clear();
    operationErrors.value = [];
    void load();
  },
  { immediate: true }
);
watch(scope, () => {
  batches.value = [];
  operationErrors.value = [];
  void load();
});
void listenImageLibraryChanges(() => {
  if (!busy.value) void load();
})
  .then((stop) => {
    if (disposed) stop();
    else unlisten = stop;
  })
  .catch((error) => errors.handle(error, { showToUser: false }));
onScopeDispose(() => {
  disposed = true;
  unlisten?.();
});

function filePath(library: string, path: string) {
  return isImageLibrary(library)
    ? getAppConfigDir().then((root) =>
        join(root, imageLibraryDirectory(library), path)
      )
    : getAgentPrivateAssetPath(library, path);
}
async function imageUrl(library: string, path: string | undefined) {
  if (!path) return;
  try {
    return convertFileSrc(await filePath(library, path));
  } catch (error) {
    errors.handle(error, { showToUser: false });
  }
}
watch(
  () => activeBatch.value?.id,
  () => {
    selected.value.clear();
    focusedItem.value = "";
  }
);
watch(activeBatch, async (batch, _, onCleanup) => {
  if (!batch) {
    thumbs.value = {};
    return;
  }
  let current = true;
  onCleanup(() => {
    current = false;
  });
  const results = await Promise.all(
    batch.items.map(async ({ id, asset, group }) => {
      const path =
        asset?.type === "image"
          ? asset.path
          : (asset?.thumbnailPath ??
            (group?.icon?.startsWith("assets/") ? group.icon : undefined));
      return [id, await imageUrl(batch.library, path)] as const;
    })
  );
  if (current)
    thumbs.value = Object.fromEntries(
      results.filter((entry): entry is readonly [string, string] => !!entry[1])
    );
});
watch(activeBatch, async (batch, previous, onCleanup) => {
  if (batch?.library !== previous?.library) catalog.value = undefined;
  catalogFailed.value = false;
  if (!batch) return;
  let current = true;
  onCleanup(() => {
    current = false;
  });
  try {
    const data = await getLibraryCatalog(batch.library);
    if (current) catalog.value = data;
  } catch (error) {
    errors.handle(error, { showToUser: false });
    if (current) catalogFailed.value = true;
  }
});
watch([item, catalog], async ([value, source], _, onCleanup) => {
  compare.value = undefined;
  if (
    !value ||
    value.kind !== "replace" ||
    value.asset?.type !== "image" ||
    !activeBatch.value
  )
    return;
  let current = true;
  const { library } = activeBatch.value;
  onCleanup(() => {
    current = false;
  });
  const replacement = source?.assets?.find(
    ({ entryId }) => entryId === value.asset?.entryId
  );
  const [before, after] = await Promise.all([
    imageUrl(library, value.asset.path),
    imageUrl(library, replacement?.path),
  ]);
  if (current) compare.value = { before, after };
});

function chooseBatch(batch: TrashBatch) {
  focusedBatch.value = batch.id;
  operationErrors.value = [];
  recoveryOptions.value = destinationOptions.value = false;
}
function focusItem(id: string) {
  focusedItem.value = id;
  recoveryOptions.value = destinationOptions.value = false;
}
function toggle(id: string, checked: unknown) {
  if (checked) selected.value.add(id);
  else selected.value.delete(id);
}
async function process(
  batch: TrashBatch,
  selection: RestoreSelection,
  purge = false
) {
  if (busy.value) return;
  busy.value = true;
  operationErrors.value = [];
  try {
    const result = await processTrash(batch, selection, purge);
    operationErrors.value = result.errors.map(({ reason }) => reason);
    if (result.count) {
      customMessage.success(
        purge ? `已清理 ${result.count} 项` : `已恢复 ${result.count} 项`
      );
      recoveryOptions.value = false;
    }
  } catch (error) {
    operationErrors.value = [
      error instanceof Error
        ? error.message
        : purge
          ? "清理失败，请重试"
          : "恢复失败，请重试",
    ];
    errors.handle(error, { showToUser: false });
  } finally {
    await load();
    busy.value = false;
  }
}
function restorePicked(batch: TrashBatch) {
  const itemIds = [...selected.value];
  return process(batch, itemIds.length ? { itemIds } : {});
}
function restoreThis(batch: TrashBatch, entry: TrashItem, replace = false) {
  return process(batch, { itemIds: [entry.id], replace });
}
function startRecovery(entry: TrashItem) {
  restoreName.value = trashItemName(entry);
  restoreGroup.value = undefined;
  destinationOptions.value = false;
  recoveryOptions.value = true;
}
function retryRestore(batch: TrashBatch, entry: TrashItem) {
  return process(batch, {
    itemIds: [entry.id],
    name: restoreName.value.trim(),
    group: restoreGroup.value,
  });
}
async function confirmCleanup(
  batchesToClean: TrashBatch[],
  selection: RestoreSelection = {}
) {
  const total =
    selection.itemIds?.length ??
    batchesToClean.reduce((count, { items }) => count + items.length, 0);
  if (busy.value || !total) return;
  const library = batchesToClean[0]?.name;
  const label =
    library && batchesToClean.every(({ name }) => name === library)
      ? `「${library}」`
      : "这些批次";
  try {
    await ElMessageBox.confirm(
      `清理${label}中的 ${total} 项？清理后将从最近删除移除。`,
      "清理最近删除",
      { type: "warning", lockScroll: false, confirmButtonText: "清理" }
    );
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      errors.error(error, "清理确认失败");
    return;
  }
  if (batchesToClean.length === 1) {
    await process(batchesToClean[0]!, selection, true);
    return;
  }
  busy.value = true;
  operationErrors.value = [];
  try {
    let cleared = 0;
    for (const batch of batchesToClean) {
      try {
        const result = await processTrash(batch, selection, true);
        cleared += result.count;
        operationErrors.value.push(
          ...result.errors.map(({ reason }) => reason)
        );
      } catch (error) {
        operationErrors.value.push(
          error instanceof Error ? error.message : `${batch.name}清理失败`
        );
        errors.handle(error, { showToUser: false });
      }
    }
    if (cleared) customMessage.success(`已清理 ${cleared} 项`);
  } finally {
    await load();
    busy.value = false;
  }
}

async function startSaveAs(entry: TrashItem) {
  restoreName.value = trashItemName(entry);
  saveTo.value = PUBLIC_LIBRARY;
  destinationOptions.value = true;
  recoveryOptions.value = false;
  try {
    destinations.value = (await listLibraryOwners()).filter(({ id }) =>
      isImageLibrary(id)
    );
  } catch (error) {
    errors.error(error, "读取可用图库失败");
  }
}

async function saveAs(batch: TrashBatch, entry: TrashItem) {
  if (!entry.asset || busy.value) return;
  busy.value = true;
  try {
    const bytes = await readFile(
      await filePath(batch.library, entry.asset.path)
    );
    const owner =
      saveTo.value === PUBLIC_LIBRARY
        ? { kind: "public" as const }
        : { kind: "profile" as const, id: saveTo.value.slice(8) };
    await addMaterial(owner, restoreName.value.trim() || entry.asset.id, bytes);
    customMessage.success("已另存图片");
    destinationOptions.value = false;
  } catch (error) {
    errors.error(error, "另存图片失败");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <BaseDialog
    :model-value="true"
    title="最近删除"
    width="92%"
    max-width="1000px"
    :before-close="() => !busy"
    @update:model-value="emit('close')"
  >
    <template #content>
      <div class="trash-toolbar">
        <el-radio-group v-model="scope" size="small" :disabled="busy">
          <el-radio-button value="current">当前库</el-radio-button>
          <el-radio-button value="all">全部库</el-radio-button>
        </el-radio-group>
        <el-input
          v-model="search"
          :prefix-icon="Search"
          aria-label="搜索最近删除"
          placeholder="搜索素材名称"
          clearable
        />
        <span v-if="totalBytes" class="secondary"
          >原件 {{ formatBytes(totalBytes) }}</span
        >
        <el-button
          v-if="scope === 'current' && batches.length"
          :disabled="busy"
          @click="confirmCleanup(batches)"
          >清空当前库</el-button
        >
      </div>
      <div v-if="loadingError" class="empty" role="alert">
        {{ loadingError }}
        <el-button type="primary" link @click="load">重试</el-button>
      </div>
      <p v-else-if="!activeBatch" class="empty">
        {{
          reading
            ? "正在读取最近删除…"
            : search
              ? "没有匹配的素材"
              : "最近删除为空"
        }}
      </p>
      <div v-else class="trash-layout" :aria-busy="busy || reading">
        <nav class="batch-list" aria-label="删除批次">
          <button
            v-for="batch in visibleBatches"
            :key="batch.id"
            type="button"
            :disabled="busy"
            class="batch-choice"
            :class="{ active: batch.id === activeBatch.id }"
            :aria-current="batch.id === activeBatch.id ? 'true' : undefined"
            @click="chooseBatch(batch)"
          >
            <strong>{{ batch.name }}</strong>
            <span
              >{{ dateTime.format(batch.time) }} ·
              {{ batch.items.length }} 项</span
            >
          </button>
        </nav>
        <section class="batch-content" aria-label="批次详情">
          <header class="batch-header">
            <div>
              <strong>{{ activeBatch.name }}</strong>
              <div class="secondary">
                {{ activeBatch.actor }} ·
                {{ dateTime.format(activeBatch.time) }} · 剩余 {{ daysLeft }} 天
              </div>
              <div class="secondary">
                清理日期 {{ dateTime.format(activeBatch.expires) }}
              </div>
            </div>
            <div class="actions">
              <el-button
                type="primary"
                :loading="busy"
                @click="restorePicked(activeBatch)"
              >
                {{ selected.size ? `恢复 ${selected.size} 项` : "恢复整批" }}
              </el-button>
              <el-button
                :disabled="busy"
                @click="
                  confirmCleanup(
                    [activeBatch],
                    selected.size ? { itemIds: [...selected] } : {}
                  )
                "
              >
                {{ selected.size ? "清理选中项" : "清理整批" }}
              </el-button>
            </div>
          </header>
          <div v-if="operationErrors.length" class="errors" role="alert">
            <div v-for="(message, index) in operationErrors" :key="index">
              {{ message }}
            </div>
          </div>
          <div class="item-list">
            <div
              v-for="entry in activeItems"
              :key="entry.id"
              class="trash-item"
              :class="{ active: item?.id === entry.id }"
            >
              <el-checkbox
                :model-value="selected.has(entry.id)"
                :disabled="busy"
                :aria-label="`选择${trashItemName(entry)}`"
                @change="toggle(entry.id, $event)"
              />
              <button
                type="button"
                class="item-button"
                @click="focusItem(entry.id)"
              >
                <img
                  v-if="thumbs[entry.id]"
                  :src="thumbs[entry.id]"
                  alt=""
                  loading="lazy"
                />
                <span class="item-name">{{ trashItemName(entry) }}</span>
                <span class="secondary">{{
                  entry.kind === "group"
                    ? "分组"
                    : entry.kind === "replace"
                      ? "换下版本"
                      : "素材"
                }}</span>
              </button>
            </div>
          </div>
          <div v-if="item" class="item-detail">
            <div
              v-if="item.kind === 'replace' && item.asset?.type === 'image'"
              class="comparison"
            >
              <figure v-for="side in ['before', 'after'] as const" :key="side">
                <button
                  v-if="compare?.[side]"
                  type="button"
                  @click="viewer.show(compare![side]!)"
                >
                  <img :src="compare[side]" alt="" />
                </button>
                <div v-else class="image-empty">图片不可预览</div>
                <figcaption>
                  {{ side === "before" ? "待恢复图片" : "当前图片" }}
                </figcaption>
              </figure>
            </div>
            <div v-else class="detail-heading">
              <button
                v-if="thumbs[item.id]"
                type="button"
                @click="viewer.show(thumbs[item.id]!)"
              >
                <img :src="thumbs[item.id]" alt="" />
              </button>
              <div>
                <strong>{{ trashItemName(item) }}</strong>
                <div v-if="item.asset?.description" class="secondary">
                  {{ item.asset.description }}
                </div>
              </div>
            </div>
            <div
              v-if="recoveryOptions && item.kind === 'delete'"
              class="item-controls"
            >
              <el-input
                v-model="restoreName"
                aria-label="恢复后的名称"
                placeholder="恢复后的名称"
              />
              <el-select
                v-model="restoreGroup"
                aria-label="恢复目标分组"
                placeholder="原分组"
              >
                <el-option value="default" label="未分组" />
                <el-option
                  v-for="group in groups"
                  :key="group.id"
                  :value="group.id"
                  :label="group.displayName"
                />
              </el-select>
              <el-button
                type="primary"
                :loading="busy"
                @click="retryRestore(activeBatch, item)"
                >恢复</el-button
              >
            </div>
            <div v-if="destinationOptions" class="item-controls">
              <el-input
                v-model="restoreName"
                aria-label="另存后的名称"
                placeholder="另存后的名称"
              />
              <el-select v-model="saveTo" aria-label="另存目标图库">
                <el-option value="public:" label="公共图库" />
                <el-option
                  v-for="owner in destinations.filter(
                    ({ id }) => id !== PUBLIC_LIBRARY
                  )"
                  :key="owner.id"
                  :value="owner.id"
                  :label="owner.displayName || owner.name"
                />
              </el-select>
              <el-button
                type="primary"
                :loading="busy"
                @click="saveAs(activeBatch, item)"
                >另存</el-button
              >
            </div>
            <div class="actions">
              <el-button
                :disabled="busy"
                @click="restoreThis(activeBatch, item)"
                >恢复此项</el-button
              >
              <el-button
                v-if="item.kind === 'delete' && !catalogFailed"
                :disabled="busy"
                @click="startRecovery(item)"
                >改名或选分组</el-button
              >
              <el-button
                v-if="
                  item.kind === 'replace' &&
                  catalog?.assets?.some(
                    ({ entryId, path }) =>
                      entryId === item?.asset?.entryId &&
                      path !== item?.replacement
                  )
                "
                :disabled="busy || !compare?.before || !compare?.after"
                @click="restoreThis(activeBatch, item, true)"
                >用上图替换当前图片</el-button
              >
              <el-button
                v-if="item.asset?.type === 'image'"
                :disabled="busy"
                @click="startSaveAs(item)"
                >另存到图库</el-button
              >
            </div>
          </div>
        </section>
      </div>
    </template>
    <template #footer>
      <el-button :disabled="busy" @click="emit('close')">关闭</el-button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.trash-toolbar,
.batch-header,
.actions,
.item-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.trash-toolbar .el-input {
  flex: 1 1 180px;
}
.trash-toolbar {
  margin-bottom: 12px;
}
.trash-layout {
  display: grid;
  grid-template-columns: minmax(134px, 1fr) minmax(0, 3fr);
  min-height: 340px;
}
.batch-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 10px;
  border-right: 1px solid var(--border-color);
}
.batch-choice,
.item-button {
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
  border: 0;
  min-width: 0;
}
.batch-choice {
  display: grid;
  gap: 4px;
  background: var(--card-bg);
  padding: 8px;
  border-radius: 6px;
}
.batch-choice:hover,
.batch-choice.active,
.trash-item.active {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
.batch-choice span,
.secondary {
  color: var(--text-color-secondary);
  font-size: 12px;
}
.batch-content {
  display: grid;
  align-content: start;
  gap: 10px;
  min-width: 0;
  padding-left: 12px;
}
.batch-header {
  justify-content: space-between;
}
.actions .el-button {
  margin: 0;
}
.item-list {
  max-height: 230px;
  overflow: auto;
  display: grid;
  gap: 3px;
}
.trash-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border-radius: 6px;
}
.item-button {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  background: transparent;
  padding: 4px 0;
  min-height: 40px;
}
.item-button img {
  width: 34px;
  height: 34px;
  border-radius: 3px;
  object-fit: contain;
  background: var(--input-bg);
}
.item-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.item-detail {
  display: grid;
  gap: 10px;
  border-top: 1px solid var(--border-color);
  padding-top: 10px;
}
.detail-heading {
  display: flex;
  align-items: center;
  gap: 12px;
}
.comparison {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.comparison figure {
  margin: 0;
  text-align: center;
}
.comparison figure img {
  width: 100%;
  height: 120px;
  object-fit: contain;
}
.detail-heading button,
.comparison button {
  border: 0;
  padding: 0;
  background: var(--input-bg);
  cursor: zoom-in;
  width: 100%;
}
.detail-heading button,
.detail-heading img {
  width: 70px;
  height: 70px;
  object-fit: contain;
}
.comparison figcaption,
.image-empty {
  color: var(--text-color-secondary);
  font-size: 12px;
}
.image-empty {
  min-height: 120px;
  display: grid;
  place-items: center;
  background: var(--input-bg);
}
.item-controls .el-input,
.item-controls .el-select {
  flex: 1 1 140px;
}
.empty {
  text-align: center;
  padding: 32px 8px;
  color: var(--text-color-secondary);
}
.errors {
  max-height: 80px;
  overflow: auto;
  color: var(--el-color-danger);
  font-size: 12px;
}
@media (max-width: 580px) {
  .trash-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .batch-list {
    flex-direction: row;
    flex-wrap: wrap;
    padding: 0 0 8px;
    border-right: 0;
  }
  .batch-content {
    padding: 0;
  }
}
</style>
