import type { LlmOperation, ModelRouteBinding } from "@aiohub/llm-core";
import type { LlmProfile, LlmModelInfo } from "@/types/llm-profiles";
import { createModuleErrorHandler } from "@/utils/errorHandler";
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
/**
 * 模型管理逻辑
 * 负责模型的增删改、从 API 获取模型列表
 */
import { mergeDiscoveredModelRouting } from "@aiohub/llm-core";
import { fetchModelsFromApi } from "@/llm-apis/model-fetcher";
import { useModelMetadata } from "@/composables/useModelMetadata";
import { customMessage } from "@/utils/customMessage";
import type { Ref, ComputedRef } from "vue";
import { getCurrentScope, onScopeDispose, ref, watch } from "vue";

const errorHandler = createModuleErrorHandler("LlmServiceSettings/ModelEditor");

function mergeFetchedRouteDeclarations(
  existingModels: LlmModelInfo[],
  fetchedModels: LlmModelInfo[]
): LlmModelInfo[] {
  const fetchedById = new Map(fetchedModels.map((model) => [model.id, model]));
  return existingModels.map((existing) => {
    const fetched = fetchedById.get(existing.id);
    const routing = mergeDiscoveredModelRouting(
      existing.routing,
      fetched?.routing
    );
    return routing === existing.routing ? existing : { ...existing, routing };
  });
}

export function useModelEditor(
  editForm: Ref<LlmProfile>,
  selectedProfile: ComputedRef<LlmProfile | null>
) {
  const { loadRules, materializeModel } = useModelMetadata();
  // 模型编辑对话框状态
  const showModelDialog = ref(false);
  const editingModel = ref<LlmModelInfo | null>(null);
  const isEditingModel = ref(false);

  // 批量添加模型对话框状态
  const showBatchAddDialog = ref(false);

  // 模型获取对话框状态
  const showModelFetcherDialog = ref(false);
  const fetchedModels = ref<LlmModelInfo[]>([]);
  const fetchedRawResponse = ref<any>(null);
  const isFetchingModels = ref(false);
  let fetchEpoch = 0;

  watch(
    () => editForm.value.id,
    () => {
      ++fetchEpoch;
      isFetchingModels.value = false;
      showModelDialog.value = false;
      showBatchAddDialog.value = false;
      showModelFetcherDialog.value = false;
      editingModel.value = null;
      isEditingModel.value = false;
      fetchedModels.value = [];
      fetchedRawResponse.value = null;
    },
    { flush: "sync" }
  );
  if (getCurrentScope())
    onScopeDispose(() => {
      ++fetchEpoch;
    });

  // 手动添加默认进入批量添加（支持单/多模型输入），细粒度配置走列表中的单模型编辑
  const addModel = () => {
    showBatchAddDialog.value = true;
  };

  const editModel = (index: number) => {
    editingModel.value = editForm.value.models[index];
    isEditingModel.value = true;
    showModelDialog.value = true;
  };

  const handleSaveModel = (model: LlmModelInfo) => {
    if (isEditingModel.value && editingModel.value) {
      const index = editForm.value.models.findIndex(
        (m) => m.id === editingModel.value!.id
      );
      if (index !== -1) {
        editForm.value.models[index] = model;
      }
    } else {
      editForm.value.models.push(model);
    }
  };

  const deleteModel = (index: number) => {
    editForm.value.models.splice(index, 1);
  };

  const deleteModelGroup = (indices: number[]) => {
    const sortedIndices = indices.sort((a, b) => b - a);
    sortedIndices.forEach((index) => {
      editForm.value.models.splice(index, 1);
    });
    customMessage.success(`成功删除分组下的 ${indices.length} 个模型`);
  };

  const clearAllModels = () => {
    editForm.value.models = [];
    customMessage.success("已清空所有模型");
  };

  // 从 API 获取模型列表
  const fetchModels = async () => {
    if (!selectedProfile.value) {
      customMessage.error("请先选择一个配置");
      return;
    }

    const profile = JSON.parse(JSON.stringify(editForm.value)) as LlmProfile;
    const epoch = ++fetchEpoch;
    isFetchingModels.value = true;
    try {
      const { models, rawResponse } = await fetchModelsFromApi(profile);
      if (epoch !== fetchEpoch) return;

      if (models.length === 0) {
        customMessage.warning("未获取到任何模型");
        return;
      }

      // A refresh may update only remote endpoint declarations. Keep the
      // model's local capabilities and bindings; materialize protocol preferences separately.
      await loadRules();
      if (epoch !== fetchEpoch) return;
      editForm.value.models = mergeFetchedRouteDeclarations(
        editForm.value.models,
        models
      ).map(
        (model) =>
          materializeModel(model, { fields: ["protocolPreferences"] }).model
      );
      fetchedModels.value = models;
      fetchedRawResponse.value = rawResponse;
      showModelFetcherDialog.value = true;
    } catch (error: any) {
      if (epoch === fetchEpoch) errorHandler.error(error, "获取模型列表失败");
    } finally {
      if (epoch === fetchEpoch) isFetchingModels.value = false;
    }
  };

  // 添加从弹窗选择的模型
  const handleAddModels = (modelsToAdd: LlmModelInfo[]) => {
    const newModels = modelsToAdd.filter(
      (m) => !editForm.value.models.some((em) => em.id === m.id)
    );
    editForm.value.models.push(...newModels);
    customMessage.success(`成功添加 ${newModels.length} 个模型`);
  };

  // 从获取模型窗口移除已添加的模型
  const handleRemoveModels = (modelIds: string[]) => {
    if (modelIds.length === 0) return;
    const removeSet = new Set(modelIds);
    const before = editForm.value.models.length;
    editForm.value.models = editForm.value.models.filter(
      (m) => !removeSet.has(m.id)
    );
    customMessage.success(
      `成功移除 ${before - editForm.value.models.length} 个模型`
    );
  };

  // 将用户确认的路由绑定写入模型；保留远端端点声明与既有其他 operation 绑定
  const applyModelRoutes = (
    applications: Array<{
      modelId: string;
      operation: LlmOperation;
      binding: ModelRouteBinding;
    }>
  ): number => {
    let applied = 0;
    for (const { modelId, operation, binding } of applications) {
      const model = editForm.value.models.find((m) => m.id === modelId);
      if (!model) continue;
      model.routing = {
        ...(model.routing ?? {}),
        bindings: { ...model.routing?.bindings, [operation]: binding },
      };
      applied++;
    }
    return applied;
  };

  return {
    showModelDialog,
    editingModel,
    isEditingModel,
    showBatchAddDialog,
    showModelFetcherDialog,
    fetchedModels,
    fetchedRawResponse,
    isFetchingModels,
    addModel,
    editModel,
    handleSaveModel,
    deleteModel,
    deleteModelGroup,
    clearAllModels,
    fetchModels,
    handleAddModels,
    handleRemoveModels,
    applyModelRoutes,
  };
}
