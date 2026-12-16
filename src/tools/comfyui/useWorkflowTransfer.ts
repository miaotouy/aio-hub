// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Ref } from "vue";
import { useRouter } from "vue-router";
import { assetManagerEngine as assets } from "@/composables/useAssetManager";
import type { AppValue, ComfyApp } from "@/shared/runtime/comfyui";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  mediaReference,
  workflowImage,
} from "../media-generator/composables/workflowImages";

const errors = createModuleErrorHandler("comfyui/transfer");

interface WorkflowForm {
  library: Ref<ComfyApp[]>;
  active: Ref<ComfyApp | undefined>;
  pending: Ref<boolean>;
  select: (app: ComfyApp) => void;
  values: Ref<AppValue[]>;
  pictures: Ref<Record<number, string>>;
}

export function useWorkflowTransfer(form: WorkflowForm) {
  const router = useRouter();
  workflowImage.receive(
    () => !form.pending.value,
    ({ appId, index, assetId, url }) => {
      const app = form.library.value.find((item) => item.appId === appId);
      if (!app || app.inputs[index]?.kind !== "image") {
        customMessage.warning("找不到目标图片输入，请回到画廊重新选择应用");
        return;
      }
      // 切换应用会重置参数和运行位置，同一应用只替换选中的图片。
      if (form.active.value?.appId !== appId) form.select(app);
      form.values.value[index] = assetId;
      form.pictures.value[index] = url;
    }
  );

  async function sendToMediaReference(assetId: string) {
    try {
      const asset = await assets.getAssetById(assetId);
      if (asset?.type !== "image") {
        customMessage.warning("找不到结果图片，请重新获取结果");
        return;
      }
      await mediaReference.send(router, asset);
    } catch (error) {
      errors.error(error, "添加参考图失败，请重试");
    }
  }

  return { sendToMediaReference };
}
