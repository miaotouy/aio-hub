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
import { ref, watch, computed } from "vue";
import { ElMessageBox } from "element-plus";
import { invoke } from "@/platform/native/core";
import { showOpenDialog } from "@/platform/modules/dialog";
import {
  importAgentPrivateAsset,
  removeAgentPrivateAssets,
  getAgentPrivateAssetPath,
} from "../../services/agentPrivateAssetClient";
import { convertFileSrc } from "@/platform/native/core";
import { join } from "@/platform/native/path";
import { getAppConfigDir } from "@/utils/appPath";
import { getAgentStorageSubdirectory } from "../../utils/agentAssetUtils";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createModuleLogger } from "@/utils/logger";
import { useClipboard } from "@vueuse/core";
import type {
  AgentAsset,
  AssetType,
  AssetGroup,
} from "../../../../shared/agents/types";

const errorHandler = createModuleErrorHandler("AgentAssetsManager");
const logger = createModuleLogger("AgentAssetsManager");

interface Props {
  modelValue: AgentAsset[];
  assetGroups?: AssetGroup[];
  agentId: string;
  disabled?: boolean;
  active?: boolean;
}

export function useAgentAssetsManager(props: Props, emit: any) {
  const { copy } = useClipboard();

  const assets = ref<AgentAsset[]>([]);
  const assetGroups = ref<AssetGroup[]>([]);
  const isUploading = ref(false);
  const pendingUploadFileNames = new Set<string>();
  let uploadQueue: Promise<void> = Promise.resolve();
  const searchQuery = ref("");
  const selectedGroup = ref("all");
  const sortBy = ref("default");

  // 批量操作状态
  const isSelectionMode = ref(false);
  const selectedAssetIds = ref(new Set<string>());

  // 拖拽状态
  const draggingAssetId = ref<string | null>(null);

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
  const notifyUpdate = () => {
    emit("update:modelValue", assets.value);
  };

  const notifyGroupsUpdate = () => {
    emit("update:assetGroups", assetGroups.value);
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
    const targetGroup = group === "all" ? "default" : group;

    // 确定要移动的资产 ID 列表
    let idsToMove: string[] = [];

    if (
      draggingAssetId.value &&
      selectedAssetIds.value.has(draggingAssetId.value)
    ) {
      idsToMove = Array.from(selectedAssetIds.value);
    } else if (draggingAssetId.value) {
      idsToMove = [draggingAssetId.value];
    }

    if (idsToMove.length === 0) return;

    let movedCount = 0;
    assets.value.forEach((asset) => {
      if (idsToMove.includes(asset.id)) {
        if (asset.group !== targetGroup) {
          asset.group = targetGroup;
          movedCount++;
        }
      }
    });

    if (movedCount > 0) {
      notifyUpdate();
      const displayName = getGroupDisplayName(targetGroup);
      customMessage.success(`已将 ${movedCount} 个资产移动到 "${displayName}"`);
    }

    draggingAssetId.value = null;
  };

  // 批量删除
  const handleBatchDelete = async () => {
    if (selectedAssetIds.value.size === 0) return;

    const deleteAgentId = props.agentId;
    const assetsToDelete = assets.value.filter((a) =>
      selectedAssetIds.value.has(a.id)
    );
    try {
      await ElMessageBox.confirm(
        `确定要删除选中的 ${selectedAssetIds.value.size} 个资产吗？文件将移入系统回收站。`,
        "批量删除确认",
        {
          confirmButtonText: "确定删除",
          cancelButtonText: "取消",
          type: "warning",
          lockScroll: false, // 遵守规范：Tauri 环境下必须设置 lockScroll: false
        }
      );
    } catch {
      return;
    }

    if (props.agentId !== deleteAgentId) return;
    await deleteAssets(deleteAgentId, assetsToDelete);
  };

  const deleteAssets = async (agentId: string, snapshots: AgentAsset[]) => {
    let result;
    try {
      result = await removeAgentPrivateAssets(
        agentId,
        snapshots.map((a) => a.path)
      );
    } catch (error) {
      const partial = (
        error as {
          details?: {
            removed?: string[];
            failed?: { path: string; message: string }[];
          };
        }
      )?.details;
      if (partial?.removed)
        result = { removed: partial.removed, failed: partial.failed ?? [] };
      errorHandler.error(error, "删除资产失败");
    }
    if (!result || props.agentId !== agentId) return;
    const removed = new Set(result.removed);
    const matches = (a: AgentAsset) =>
      removed.has(a.path) &&
      snapshots.some((s) => s.id === a.id && s.path === a.path);
    const count = assets.value.filter(matches).length;
    assets.value = assets.value.filter((a) => !matches(a));
    if (count) {
      notifyUpdate();
      emit("physical-change");
      customMessage.success("已移入回收站 " + count + " 个资产");
    }
    selectedAssetIds.value = new Set(
      assets.value
        .filter((a) => selectedAssetIds.value.has(a.id))
        .map((a) => a.id)
    );
    if (!selectedAssetIds.value.size) isSelectionMode.value = false;
    if (result.failed.length)
      customMessage.warning(
        result.failed.map((f) => f.path + "：" + f.message).join("；")
      );
  };

  // 执行批量移动
  const handleBatchMove = (targetGroup: string) => {
    if (!targetGroup) {
      customMessage.warning("请选择目标分组");
      return;
    }

    let count = 0;
    assets.value.forEach((asset) => {
      if (selectedAssetIds.value.has(asset.id)) {
        if (asset.group !== targetGroup) {
          asset.group = targetGroup;
          count++;
        }
      }
    });

    notifyUpdate();
    const displayName = getGroupDisplayName(targetGroup);
    customMessage.success(`已移动 ${count} 个资产到 "${displayName}"`);
    selectedAssetIds.value.clear();
    isSelectionMode.value = false;
  };

  const reorderGroups = (groups: AssetGroup[]) => {
    assetGroups.value = groups.map((group, sortOrder) => ({
      ...group,
      sortOrder,
    }));
    notifyGroupsUpdate();
  };

  // 保存分组（创建或更新）
  const saveGroup = (
    groupForm: Omit<AssetGroup, "sortOrder">,
    isEdit: boolean
  ) => {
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
      const index = assetGroups.value.findIndex((g) => g.id === id);
      if (index < 0) return false;
      assetGroups.value[index] = { ...assetGroups.value[index], ...group };
      notifyGroupsUpdate();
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
    const assetsInGroup = assets.value.filter(
      (a) => a.group === group.id
    ).length;
    const message =
      assetsInGroup > 0
        ? `确定要删除分组 "${group.displayName}" 吗？其中的 ${assetsInGroup} 个资产将移至"未分组"。<br>`
        : `确定要删除分组 "${group.displayName}" 吗？`;

    try {
      await ElMessageBox.confirm(message, "删除分组确认", {
        confirmButtonText: "确定删除",
        cancelButtonText: "取消",
        type: "warning",
        dangerouslyUseHTMLString: true,
        lockScroll: false, // 遵守规范：Tauri 环境下必须设置 lockScroll: false
      });
    } catch {
      return;
    }

    assets.value.forEach((asset) => {
      if (asset.group === group.id) {
        asset.group = "default";
      }
    });

    const index = assetGroups.value.findIndex((g) => g.id === group.id);
    if (index > -1) {
      assetGroups.value.splice(index, 1);
    }

    if (selectedGroup.value === group.id) {
      selectedGroup.value = "all";
    }

    notifyUpdate();
    notifyGroupsUpdate();
    customMessage.success("分组已删除");
  };

  // 获取分组显示名称
  const getGroupDisplayName = (groupId: string) => {
    if (!groupId || groupId === "default") return "未分组";
    const group = assetGroups.value.find((g) => g.id === groupId);
    return group?.displayName || groupId;
  };

  // 打开资产目录
  const handleOpenAssetsDir = async () => {
    try {
      const appDir = await getAppConfigDir();
      const assetsPath = await join(
        appDir,
        getAgentStorageSubdirectory(props.agentId, "assets")
      );
      logger.info("尝试打开资产目录", {
        appDir,
        agentId: props.agentId,
        assetsPath,
      });
      await invoke("open_file_directory", { filePath: assetsPath });
    } catch (error) {
      logger.error("打开资产目录失败", error);
      errorHandler.error(error, "打开资产目录失败");
    }
  };

  // 获取资产的真实 URL
  const getAssetUrl = async (asset: AgentAsset) => {
    try {
      const fullPath = await getAgentPrivateAssetPath(
        props.agentId,
        asset.path
      );
      return convertFileSrc(fullPath);
    } catch (error) {
      logger.error("获取资产路径失败", error);
      return "";
    }
  };

  const extractBaseName = (fileName: string): string => {
    const lastDot = fileName.lastIndexOf(".");
    if (lastDot > 0) {
      return fileName.substring(0, lastDot);
    }
    return fileName;
  };

  const inferAssetType = (mimeType: string): AssetType => {
    if (mimeType.startsWith("image/")) return "image";
    if (mimeType.startsWith("audio/")) return "audio";
    if (mimeType.startsWith("video/")) return "video";
    return "file";
  };

  const saveAssetInput = async (
    agentId: string,
    fileName: string,
    input: File | string,
    group: string
  ) => {
    const info = await importAgentPrivateAsset(
      agentId,
      fileName,
      input,
      extractBaseName(fileName)
    );
    // Late completion belongs to the original editor; the background receipt retains its result.
    if (props.agentId !== agentId) return false;
    const base = extractBaseName(info.filename);
    const handles = new Set(assets.value.map((asset) => asset.id));
    let id = base;
    for (let i = 1; handles.has(id); i++) id = `${base}-${i}`;
    const newAsset: AgentAsset = {
      entryId: crypto.randomUUID(),
      id,
      path: info.path,
      filename: fileName,
      type: inferAssetType(info.mimeType),
      size: info.size,
      mimeType: info.mimeType,
      usage: "inline",
      group,
      thumbnailPath: info.thumbnailPath,
    };
    assets.value.push(newAsset);
    if (info.warning) customMessage.warning(info.warning);
    return true;
  };

  const getSelectedUploadGroup = () =>
    selectedGroup.value === "all" || selectedGroup.value === "default"
      ? "default"
      : selectedGroup.value;

  const finalizeUpload = (successCount: number, skipCount: number) => {
    if (successCount > 0) {
      notifyUpdate();
      emit("physical-change");
      customMessage.success(
        `成功上传 ${successCount} 个资产${skipCount > 0 ? `（跳过 ${skipCount} 个同名资产）` : ""}`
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
    if (props.disabled || props.active === false || !props.agentId) return;

    const queuedUploads: AssetUpload[] = [];
    let existingAssetCount = 0;
    const uploadGroup = getSelectedUploadGroup();
    const uploadAgentId = props.agentId;

    for (const upload of uploads) {
      if (assets.value.some((asset) => asset.filename === upload.fileName)) {
        existingAssetCount++;
        continue;
      }
      if (pendingUploadFileNames.has(uploadAgentId + ":" + upload.fileName)) {
        continue;
      }

      pendingUploadFileNames.add(uploadAgentId + ":" + upload.fileName);
      queuedUploads.push(upload);
    }

    if (queuedUploads.length === 0) {
      finalizeUpload(0, existingAssetCount);
      return;
    }

    isUploading.value = true;
    let applied = 0;
    const uploadTask = uploadQueue.then(async () => {
      for (const upload of queuedUploads) {
        if (
          await saveAssetInput(
            uploadAgentId,
            upload.fileName,
            upload.input,
            uploadGroup
          )
        )
          applied++;
      }
    });
    uploadQueue = uploadTask.catch(() => undefined);

    try {
      await uploadTask;
    } catch (error) {
      errorHandler.error(error, "上传资产失败");
    } finally {
      if (props.agentId === uploadAgentId)
        finalizeUpload(applied, existingAssetCount);
      queuedUploads.forEach((upload) =>
        pendingUploadFileNames.delete(uploadAgentId + ":" + upload.fileName)
      );
      isUploading.value = pendingUploadFileNames.size > 0;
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
    if (props.disabled || props.active === false || !props.agentId) return;
    const agentId = props.agentId;
    try {
      const selected = await showOpenDialog({
        multiple: true,
        directory: false,
      });
      if (!selected || props.agentId !== agentId) return;
      await handleFileUpload(Array.isArray(selected) ? selected : [selected]);
    } catch (error) {
      errorHandler.error(error, "选择资产文件失败");
    }
  };

  const handlePaste = async (event: ClipboardEvent) => {
    if (props.disabled || props.active === false || !props.agentId) return;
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
  const handleDeleteAsset = async (asset: AgentAsset) => {
    const deleteAgentId = props.agentId;
    try {
      await ElMessageBox.confirm(
        `确定要删除资产 "${asset.filename}" 吗？文件将移入系统回收站。`,
        "删除确认",
        {
          confirmButtonText: "确定删除",
          cancelButtonText: "取消",
          type: "warning",
          lockScroll: false, // 遵守规范：Tauri 环境下必须设置 lockScroll: false
        }
      );

      if (props.agentId === deleteAgentId)
        await deleteAssets(deleteAgentId, [asset]);
    } catch (error) {
      if (error === "cancel") return;
      errorHandler.error(error, "删除资产失败");
    }
  };

  // Metadata updates stay in the agent editor draft.
  const applyGeneratedDescription = (
    snapshot: AgentAsset,
    description: string
  ) => {
    const index = assets.value.findIndex(
      (asset) => asset.path === snapshot.path && asset.id === snapshot.id
    );
    const current = assets.value[index];
    if (
      !current ||
      (current.description || "") !== (snapshot.description || "")
    )
      return false;
    assets.value = assets.value.map((asset, position) =>
      position === index ? { ...asset, description } : asset
    );
    notifyUpdate();
    return true;
  };

  const saveEdit = (
    editingAsset: AgentAsset,
    editForm: { id: string; description: string; group: string }
  ) => {
    if (!editForm.id.trim()) {
      customMessage.warning("请输入资产 ID");
      return false;
    }
    const index = assets.value.findIndex((asset) =>
      editingAsset.entryId
        ? asset.entryId === editingAsset.entryId
        : asset.path === editingAsset.path
    );
    if (index < 0) {
      customMessage.warning("资产已被移除，请关闭编辑窗口");
      return false;
    }
    if (
      assets.value.some(
        (asset, position) => asset.id === editForm.id && position !== index
      )
    ) {
      customMessage.warning("该 ID 已存在，请使用唯一的 ID");
      return false;
    }
    assets.value = assets.value.map((asset, position) =>
      position === index ? { ...asset, ...editForm } : asset
    );
    notifyUpdate();
    customMessage.success("资产信息已更新");
    return true;
  };
  return {
    assets,
    assetGroups,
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
    handleFileUpload,
    handleFileObjectsUpload,
    selectAssetFiles,
    handlePaste,
    handleDeleteAsset,
    saveEdit,
    applyGeneratedDescription,
  };
}
