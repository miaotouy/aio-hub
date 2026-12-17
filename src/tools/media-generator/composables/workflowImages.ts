// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { onMounted, ref, shallowRef, watch } from "vue";
import type { Router } from "vue-router";
import { usePageActivity } from "@/composables/usePageActivity";
import type { Asset } from "@/types/asset-management";
import definition from "../media-generator.definition";

type TransferTab = "workflows" | "workbench" | "gallery";
const requestedTab = shallowRef<TransferTab>();

async function openMediaTab(router: Router, tab: TransferTab) {
  const { path } = definition;
  if (router.currentRoute.value.path !== path) {
    const failure = await router.push(path);
    if (failure || router.currentRoute.value.path !== path) {
      throw new Error("页面打开失败，请重试");
    }
  }
  requestedTab.value = tab;
}

export function openMediaGallery(router: Router): Promise<void> {
  return openMediaTab(router, "gallery");
}

export function openWorkflowApps(router: Router): Promise<void> {
  return openMediaTab(router, "workflows");
}

// 路由完成时页面可能还在加载。只让活动页面接收一次，普通返回沿用上次选中的标签。
export function useMediaTab() {
  const activeTab = ref("workbench");
  const active = usePageActivity();
  watch(
    [requestedTab, active],
    ([tab, visible]) => {
      if (!tab || !visible) return;
      activeTab.value = tab;
      requestedTab.value = undefined;
    },
    { immediate: true }
  );
  return activeTab;
}

// 切页后再投递，图片等懒加载的表单或工作台会话就绪后消费。
function imageTransfer<T>(tab: TransferTab) {
  const image = shallowRef<T>();

  async function send(router: Router, value: T) {
    await openMediaTab(router, tab);
    image.value = value;
  }

  function receive(ready: () => boolean, apply: (value: T) => void) {
    const active = usePageActivity();
    onMounted(() => {
      watch(
        [image, active, ready],
        ([value, visible, initialized]) => {
          if (value === undefined || !visible || !initialized) return;
          image.value = undefined;
          apply(value);
        },
        { immediate: true }
      );
    });
  }

  return { send, receive };
}

export const workflowImage = imageTransfer<{
  appId: string;
  index: number;
  assetId: string;
  url: string;
}>("workflows");
export const mediaReference = imageTransfer<Asset>("workbench");
