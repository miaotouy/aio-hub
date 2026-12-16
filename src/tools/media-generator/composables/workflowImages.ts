// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { onMounted, shallowRef, watch } from "vue";
import type { Router } from "vue-router";
import { usePageActivity } from "@/composables/usePageActivity";
import type { Asset } from "@/types/asset-management";

// 同窗口的一次性投递。路由完成时目标页面可能还在挂载，也可能已从缓存恢复。
function imageTransfer<T>(path: string) {
  const image = shallowRef<T>();

  async function send(router: Router, value: T) {
    const failure = await router.push(path);
    if (failure || router.currentRoute.value.path !== path) {
      throw new Error("页面打开失败，请重试");
    }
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
}>("/comfyui");
export const mediaReference = imageTransfer<Asset>("/media-generator");
