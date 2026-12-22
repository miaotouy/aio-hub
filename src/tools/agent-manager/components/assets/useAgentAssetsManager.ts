// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { assetGroupIdIssue } from "@/shared/agents/assetGroupId";
import {
  ref,
  shallowRef,
  watch,
  computed,
  inject,
  onScopeDispose,
  type ShallowRef,
} from "vue";
import { ElMessageBox } from "element-plus";
import { invoke } from "@/platform/native/core";
import { showOpenDialog } from "@/platform/modules/dialog";
import { getAgentPrivateAssetPath } from "../../services/agentPrivateAssetClient";
import type { AgentAssetDraft } from "../../services/agentAssetDraft";
import { effectiveAssetGroup } from "@/shared/agents/asset-refs";
import { convertFileSrc } from "@/platform/native/core";
import { join } from "@/platform/native/path";
import { getAppConfigDir } from "@/utils/appPath";
import { getAgentStorageSubdirectory } from "../../utils/agentAssetUtils";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createModuleLogger } from "@/utils/logger";
import { useClipboard } from "@vueuse/core";
import type { AgentAsset, AssetGroup } from "../../../../shared/agents/types";

const errorHandler = createModuleErrorHandler("AgentAssetsManager");
const logger = createModuleLogger("AgentAssetsManager");

interface Props {
  modelValue: AgentAsset[];
  assetGroups?: AssetGroup[];
  agentId: string;
  disabled?: boolean;
  active?: boolean;
}

interface Emit {
  (event: "update:modelValue", assets: AgentAsset[]): void;
  (event: "update:assetGroups", groups: AssetGroup[]): void;
}

const sameAsset = (asset: AgentAsset, snapshot: AgentAsset) =>
  asset.path === snapshot.path &&
  (snapshot.entryId
    ? asset.entryId === snapshot.entryId
    : asset.id === snapshot.id);

function createOperationScope() {
  return {
    uploadQueue: Promise.resolve(),
    uploadingNames: new Set<string>(),
    removing: false,
  };
}

export function useAgentAssetsManager(props: Props, emit: Emit) {
  const { copy } = useClipboard();
  const assetDraft = inject<ShallowRef<AgentAssetDraft | undefined>>(
    "agent-asset-draft",
    shallowRef()
  );
  const confirmAssetRemoval = inject<
    ((assets: AgentAsset[]) => Promise<boolean>) | undefined
  >("agent-confirm-asset-removal", undefined);

  const assets = ref<AgentAsset[]>([]);
  const assetGroups = ref<AssetGroup[]>([]);
  const isUploading = ref(false);
  let operationScope = createOperationScope();
  const searchQuery = ref("");
  const selectedGroup = ref("all");
  const sortBy = ref("default");

  // 批量操作状态
  const isSelectionMode = ref(false);
  const selectedAssetIds = ref(new Set<string>());

  // 拖拽状态
  const draggingAssetId = ref<string | null>(null);

  const canEdit = computed(
    () =>
      !!assetDraft.value &&
      !!props.agentId &&
      !props.disabled &&
      props.active !== false
  );
  const isCurrent = (scope: typeof operationScope) =>
    scope === operationScope && canEdit.value;
  watch(
    [() => props.agentId, () => props.active, () => props.disabled, assetDraft],
    () => {
      operationScope = createOperationScope();
      isUploading.value = false;
      draggingAssetId.value = null;
      isSelectionMode.value = false;
      selectedAssetIds.value.clear();
      selectedGroup.value = "all";
    },
    { flush: "sync" }
  );
  onScopeDispose(() => {
    operationScope = createOperationScope();
  });

  // 同步外部数据
  watch(
    () => props.modelValue,
    (newVal) => {
      assets.value = [...newVal];
    },
    { immediate: true, deep: true }
  );

  watch(
    () => props.assetGroups,
    (newVal) => {
      assetGroups.value = [...(newVal || [])];
    },
    { immediate: true, deep: true }
  );

  // 分组列表（基于 assetGroups，按 sortOrder 排序）
  const sortedGroups = computed(() => {
    return [...assetGroups.value].sort((a, b) => {
      const orderA = a.sortOrder ?? 999;
      const orderB = b.sortOrder ?? 999;
      return orderA - orderB;
    });
  });

  // 获取分组的 ID 列表（用于判断是否存在）
  const groupIds = computed(() => new Set(assetGroups.value.map((g) => g.id)));

  watch(assets, (current) => {
    const ids = new Set(current.map((asset) => asset.id));
    for (const id of selectedAssetIds.value) {
      if (!ids.has(id)) selectedAssetIds.value.delete(id);
    }
    if (draggingAssetId.value && !ids.has(draggingAssetId.value))
      draggingAssetId.value = null;
  });
  watch(groupIds, (ids) => {
    if (selectedGroup.value !== "default" && !ids.has(selectedGroup.value))
      selectedGroup.value = "all";
  });

  // 检查是否存在未定义分组的资产（用于显示"未分组"）
  const hasUngroupedAssets = computed(() => {
    return assets.value.some(
      (a) => !a.group || a.group === "default" || !groupIds.value.has(a.group)
    );
  });

  // 计算各分组数量
  const groupCounts = computed(() => {
    const counts: Record<string, number> = {
      all: assets.value.length,
      default: assets.value.filter(
        (a) =>
          !a.group ||
          a.group === "default" ||
          !groupIds.value.has(a.group ?? "")
      ).length,
    };

    assetGroups.value.forEach((group) => {
      counts[group.id] = assets.value.filter(
        (a) => a.group === group.id
      ).length;
    });

    return counts;
  });

  // 过滤并排序后的资产列表
  const filteredAssets = computed(() => {
    let result = [...assets.value];

    // 1. 分组过滤
    if (selectedGroup.value === "default") {
      result = result.filter(
        (a) => !a.group || a.group === "default" || !groupIds.value.has(a.group)
      );
    } else if (selectedGroup.value !== "all") {
      result = result.filter((a) => a.group === selectedGroup.value);
    }

    // 2. 搜索过滤
    if (searchQuery.value) {
      const query = searchQuery.value.toLowerCase();
      result = result.filter(
        (asset) =>
          asset.id.toLowerCase().includes(query) ||
          asset.filename.toLowerCase().includes(query) ||
          asset.description?.toLowerCase().includes(query)
      );
    }

    // 3. 排序
    if (sortBy.value !== "default") {
      result.sort((a, b) => {
        if (sortBy.value === "name-asc") {
          return a.filename.localeCompare(b.filename, "zh-CN");
        } else if (sortBy.value === "name-desc") {
          return b.filename.localeCompare(a.filename, "zh-CN");
        } else if (sortBy.value === "id-asc") {
          return a.id.localeCompare(b.id, "zh-CN");
        } else if (sortBy.value === "id-desc") {
          return b.id.localeCompare(a.id, "zh-CN");
        } else if (sortBy.value === "size-asc") {
          return (a.size ?? 0) - (b.size ?? 0);
        } else if (sortBy.value === "size-desc") {
          return (b.size ?? 0) - (a.size ?? 0);
        }
        return 0;
      });
    }

    return result;
  });

  // 更新数据到父组件
  const updateAssets = (next: AgentAsset[]) => {
    assets.value = next;
    emit("update:modelValue", next);
  };

  const updateGroups = (next: AssetGroup[]) => {
    assetGroups.value = next;
    emit("update:assetGroups", next);
  };

  // 切换选择模式
  const toggleSelectionMode = () => {
    isSelectionMode.value = !isSelectionMode.value;
    selectedAssetIds.value.clear();
  };

  // 切换资产选中状态
  const toggleAssetSelection = (asset: AgentAsset) => {
    if (selectedAssetIds.value.has(asset.id)) {
      selectedAssetIds.value.delete(asset.id);
    } else {
      selectedAssetIds.value.add(asset.id);
    }
  };

  // 全选/取消全选
  const toggleSelectAll = () => {
    if (selectedAssetIds.value.size === filteredAssets.value.length) {
      selectedAssetIds.value.clear();
    } else {
      filteredAssets.value.forEach((a) => selectedAssetIds.value.add(a.id));
    }
  };

  // 拖拽开始
  const handleDragStart = (ev: DragEvent, asset: AgentAsset) => {
    draggingAssetId.value = asset.id;
    if (ev.dataTransfer) {
      ev.dataTransfer.effectAllowed = "move";
      ev.dataTransfer.setData("text/plain", asset.id);
    }
  };

  // 拖拽结束
  const handleDragEnd = () => {
    draggingAssetId.value = null;
  };

  // 处理放置到分组
  const handleDropOnGroup = (group: string) => {
    if (!canEdit.value) return;
    const targetGroup = group === "all" ? "default" : group;
    const draggedId = draggingAssetId.value;
    draggingAssetId.value = null;
    if (!draggedId) return;
    const ids = selectedAssetIds.value.has(draggedId)
      ? selectedAssetIds.value
      : new Set([draggedId]);
    moveAssets(ids, targetGroup);
  };

  // 批量删除
  const handleBatchDelete = () =>
    deleteAssets(
      assets.value.filter((asset) => selectedAssetIds.value.has(asset.id))
    );

  const deleteAssets = async (snapshots: AgentAsset[]) => {
    const draft = assetDraft.value;
    const scope = operationScope;
    if (!draft || !canEdit.value || scope.removing || !snapshots.length) return;

    const matches = (asset: AgentAsset) =>
      snapshots.some((snapshot) => sameAsset(asset, snapshot));
    scope.removing = true;
    try {
      const current = assets.value.filter(matches);
      if (
        !current.length ||
        (confirmAssetRemoval && !(await confirmAssetRemoval(current)))
      )
        return;
      if (!isCurrent(scope)) return;

      for (const asset of current) {
        await draft.markRemoval(asset);
        if (!isCurrent(scope)) return;
      }
      updateAssets(assets.value.filter((asset) => !matches(asset)));
      for (const { id } of current) selectedAssetIds.value.delete(id);
      if (!selectedAssetIds.value.size) isSelectionMode.value = false;
      customMessage.success(`已移除 ${current.length} 个资产，可撤销`);
    } catch (error) {
      if (isCurrent(scope) && error !== "cancel" && error !== "close")
        errorHandler.error(error, "删除资产失败");
    } finally {
      scope.removing = false;
    }
  };

  const moveAssets = (ids: Set<string>, group: string) => {
    let count = 0;
    const next = assets.value.map((asset) => {
      if (!ids.has(asset.id) || getEffectiveGroup(asset) === group)
        return asset;
      count++;
      return { ...asset, group };
    });
    if (!count) return;
    updateAssets(next);
    customMessage.success(
      `已移动 ${count} 个资产到“${getGroupDisplayName(group)}”`
    );
  };

  // 执行批量移动
  const handleBatchMove = (targetGroup: string) => {
    if (!canEdit.value) return;
    if (targetGroup !== "default" && !groupIds.value.has(targetGroup)) {
      customMessage.warning("请选择目标分组");
      return;
    }

    moveAssets(selectedAssetIds.value, targetGroup);
    selectedAssetIds.value.clear();
    isSelectionMode.value = false;
  };

  const reorderGroups = (groups: AssetGroup[]) => {
    if (!canEdit.value) return;
    updateGroups(groups.map((group, sortOrder) => ({ ...group, sortOrder })));
  };

  // 保存分组（创建或更新）
  const saveGroup = (
    groupForm: Omit<AssetGroup, "sortOrder">,
    isEdit: boolean
  ) => {
    if (!canEdit.value) return false;
    const { id, displayName, description, icon } = groupForm;

    if (!id.trim()) {
      customMessage.warning("请输入分组 ID");
      return false;
    }

    if (!displayName.trim()) {
      customMessage.warning("请输入分组名称");
      return false;
    }

    const issue = !isEdit && assetGroupIdIssue(id);
    if (issue) {
      customMessage.warning(issue);
      return false;
    }

    const group = {
      id,
      displayName,
      description: description || undefined,
      icon: icon || undefined,
    };
    if (isEdit) {
      const previous = assetGroups.value.find((g) => g.id === id);
      if (!previous) return false;
      if (
        previous.displayName === displayName &&
        (previous.description || undefined) === group.description &&
        (previous.icon || undefined) === group.icon
      )
        return true;
      updateGroups(
        assetGroups.value.map((g) => (g.id === id ? { ...g, ...group } : g))
      );
      customMessage.success("分组已更新");
    } else {
      if (groupIds.value.has(id)) {
        customMessage.warning("该分组 ID 已存在");
        return false;
      }
      reorderGroups([...sortedGroups.value, group]);
      customMessage.success("分组已创建");
    }

    return true;
  };

  // 复制分组宏到剪贴板
  const copyGroupMacro = (groupId: string) => {
    const macro = `{{assets::${groupId}}}`;
    copy(macro);
    const displayName = getGroupDisplayName(groupId);
    customMessage.success(`已复制宏: ${macro} (${displayName})`);
  };

  // 删除分组
  const deleteGroup = async (group: AssetGroup) => {
    if (!canEdit.value) return;
    const scope = operationScope;
    const assetsInGroup = assets.value.filter(
      (a) => a.group === group.id
    ).length;
    const message =
      assetsInGroup > 0
        ? `确定要删除分组“${group.displayName}”吗？其中的 ${assetsInGroup} 个资产将移至“未分组”。`
        : `确定要删除分组“${group.displayName}”吗？`;

    try {
      await ElMessageBox.confirm(
        message + "如果此分组已开启自动收藏，删除时会关闭收藏授权。",
        "删除分组",
        {
          confirmButtonText: "确定删除",
          cancelButtonText: "取消",
          type: "warning",
          lockScroll: false,
        }
      );
    } catch {
      return;
    }

    if (!isCurrent(scope) || !groupIds.value.has(group.id)) return;
    if (selectedGroup.value === group.id) {
      selectedGroup.value = "all";
    }

    if (assets.value.some((asset) => asset.group === group.id)) {
      updateAssets(
        assets.value.map((asset) =>
          asset.group === group.id ? { ...asset, group: "default" } : asset
        )
      );
    }
    updateGroups(
      assetGroups.value.filter((candidate) => candidate.id !== group.id)
    );
    customMessage.success("分组已删除");
  };

  // 获取分组显示名称
  const getGroupDisplayName = (groupId: string) => {
    if (!groupId || groupId === "default") return "未分组";
    const group = assetGroups.value.find((g) => g.id === groupId);
    return group?.displayName || groupId;
  };
  const getEffectiveGroup = (asset: AgentAsset) =>
    effectiveAssetGroup(asset, { assetGroups: assetGroups.value });

  // 打开资产目录
  const handleOpenAssetsDir = async () => {
    const agentId = props.agentId;
    try {
      const appDir = await getAppConfigDir();
      const assetsPath = await join(
        appDir,
        getAgentStorageSubdirectory(agentId, "assets")
      );
      logger.info("尝试打开资产目录", {
        appDir,
        agentId,
        assetsPath,
      });
      await invoke("open_file_directory", { filePath: assetsPath });
    } catch (error) {
      errorHandler.error(error, "打开资产目录失败");
    }
  };

  // 获取资产的真实 URL
  const getDraftPreview = (path: string) => assetDraft.value?.preview(path);
  const getAssetUrl = async (path: string) => {
    const scope = operationScope;
    try {
      const preview = getDraftPreview(path);
      if (preview) return preview;
      const fullPath = await getAgentPrivateAssetPath(props.agentId, path);
      return isCurrent(scope) ? convertFileSrc(fullPath) : "";
    } catch (error) {
      if (isCurrent(scope)) errorHandler.error(error, "获取资产预览失败");
      return "";
    }
  };

  const finalizeUpload = (successCount: number, skipCount: number) => {
    if (successCount > 0) {
      customMessage.success(
        `已添加 ${successCount} 个资产${skipCount > 0 ? `（跳过 ${skipCount} 个同名资产）` : ""}`
      );
    } else if (skipCount > 0) {
      customMessage.warning(`所选资产已全部存在，已跳过`);
    }
  };

  interface AssetUpload {
    fileName: string;
    input: File | string;
  }

  const queueAssetUploads = async (uploads: AssetUpload[]) => {
    const draft = assetDraft.value;
    const scope = operationScope;
    if (!draft || !canEdit.value) return;

    const queuedUploads: AssetUpload[] = [];
    const uploadGroup = selectedGroup.value;

    for (const upload of uploads) {
      if (scope.uploadingNames.has(upload.fileName)) continue;
      scope.uploadingNames.add(upload.fileName);
      queuedUploads.push(upload);
    }

    if (!queuedUploads.length) return;
    isUploading.value = true;
    const uploadTask = scope.uploadQueue.then(async () => {
      const staged: AgentAsset[] = [];
      let skipped = 0;
      for (const upload of queuedUploads) {
        if (!isCurrent(scope)) return;
        const current = [...assets.value, ...staged];
        if (current.some((asset) => asset.filename === upload.fileName)) {
          skipped++;
          continue;
        }
        try {
          staged.push(
            await draft.stage(
              upload.fileName,
              upload.input,
              groupIds.value.has(uploadGroup) ? uploadGroup : "default",
              current
            )
          );
        } catch (error) {
          if (isCurrent(scope))
            errorHandler.error(error, `添加资产“${upload.fileName}”失败`);
        }
      }
      if (!isCurrent(scope)) return;

      // 撤销或编辑可能在暂存期间恢复同名素材或占用同一 ID。
      const next = [...assets.value];
      for (const asset of staged) {
        if (next.some((existing) => existing.filename === asset.filename)) {
          skipped++;
          continue;
        }
        let id = asset.id;
        for (let i = 1; next.some((existing) => existing.id === id); i++)
          id = `${asset.id}-${i}`;
        next.push({ ...asset, id, group: getEffectiveGroup(asset) });
      }
      const count = next.length - assets.value.length;
      if (count) updateAssets(next);
      finalizeUpload(count, skipped);
    });
    scope.uploadQueue = uploadTask.catch(() => undefined);

    try {
      await uploadTask;
    } finally {
      for (const { fileName } of queuedUploads)
        scope.uploadingNames.delete(fileName);
      if (isCurrent(scope)) isUploading.value = scope.uploadingNames.size > 0;
    }
  };

  // 处理路径上传（Tauri 拖放或路径选择）
  const handleFileUpload = async (paths: string[]) => {
    await queueAssetUploads(
      paths.map((path) => ({
        fileName: path.split(/[/\\]/).pop() || "file",
        input: path,
      }))
    );
  };

  const selectAssetFiles = async () => {
    if (!canEdit.value) return;
    const scope = operationScope;
    try {
      const selected = await showOpenDialog({
        multiple: true,
        directory: false,
      });
      if (!selected || !isCurrent(scope)) return;
      await handleFileUpload(Array.isArray(selected) ? selected : [selected]);
    } catch (error) {
      if (isCurrent(scope)) errorHandler.error(error, "选择资产文件失败");
    }
  };

  const handlePaste = async (event: ClipboardEvent) => {
    if (!canEdit.value) return;
    const files = Array.from(event.clipboardData?.items ?? [])
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    await handleFileObjectsUpload(files);
  };

  // 处理剪贴板与 H5 拖放的内存文件
  const handleFileObjectsUpload = async (files: File[]) => {
    await queueAssetUploads(
      files.map((file) => ({
        fileName: file.name,
        input: file,
      }))
    );
  };

  // 删除资产
  const handleDeleteAsset = (asset: AgentAsset) => deleteAssets([asset]);

  const findAsset = (snapshot: AgentAsset) =>
    assets.value.find((asset) => sameAsset(asset, snapshot));
  const descriptionMatches = (asset: AgentAsset, snapshot: AgentAsset) =>
    sameAsset(asset, snapshot) &&
    asset.id === snapshot.id &&
    (asset.description || "") === (snapshot.description || "");
  const canApplyGeneratedDescription = (snapshot: AgentAsset) =>
    canEdit.value &&
    assets.value.some((asset) => descriptionMatches(asset, snapshot));
  const applyGeneratedDescriptions = (
    descriptions: Map<string, { snapshot: AgentAsset; description: string }>
  ) => {
    const skipped = new Set<string>();
    if (!canEdit.value || !descriptions.size) return skipped;
    for (const [path, { snapshot }] of descriptions) {
      if (!canApplyGeneratedDescription(snapshot)) skipped.add(path);
    }
    const next = assets.value.map((asset) => {
      const change = descriptions.get(asset.path);
      return change &&
        descriptionMatches(asset, change.snapshot) &&
        (asset.description || "") !== change.description
        ? { ...asset, description: change.description }
        : asset;
    });
    if (next.some((asset, index) => asset !== assets.value[index]))
      updateAssets(next);
    return skipped;
  };

  const saveEdit = (
    editingAsset: AgentAsset,
    editForm: { id: string; description: string; group: string }
  ) => {
    if (!canEdit.value) return false;
    if (!editForm.id.trim()) {
      customMessage.warning("请输入资产 ID");
      return false;
    }
    const current = findAsset(editingAsset);
    if (!current) {
      customMessage.warning("资产已被移除，请关闭编辑窗口");
      return false;
    }
    if (
      assets.value.some(
        (asset) => asset.id === editForm.id && asset !== current
      )
    ) {
      customMessage.warning("该 ID 已存在，请使用唯一的 ID");
      return false;
    }
    if (
      current.id === editForm.id &&
      (current.description || "") === editForm.description &&
      getEffectiveGroup(current) === editForm.group
    )
      return true;
    updateAssets(
      assets.value.map((asset) =>
        asset === current ? { ...asset, ...editForm } : asset
      )
    );
    customMessage.success("资产信息已更新");
    return true;
  };
  return {
    assets,
    assetGroups,
    assetDraft,
    canEdit,
    isUploading,
    searchQuery,
    selectedGroup,
    sortBy,
    isSelectionMode,
    selectedAssetIds,
    draggingAssetId,
    sortedGroups,
    groupIds,
    hasUngroupedAssets,
    groupCounts,
    filteredAssets,
    toggleSelectionMode,
    toggleAssetSelection,
    toggleSelectAll,
    handleDragStart,
    handleDragEnd,
    handleDropOnGroup,
    handleBatchDelete,
    handleBatchMove,
    reorderGroups,
    saveGroup,
    copyGroupMacro,
    deleteGroup,
    getGroupDisplayName,
    handleOpenAssetsDir,
    getAssetUrl,
    getDraftPreview,
    handleFileUpload,
    handleFileObjectsUpload,
    selectAssetFiles,
    handlePaste,
    handleDeleteAsset,
    saveEdit,
    findAsset,
    canApplyGeneratedDescription,
    applyGeneratedDescriptions,
  };
}
