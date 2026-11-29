// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, toValue, watch, type MaybeRefOrGetter } from "vue";
import { assetManagerEngine } from "@/composables/useAssetManager";
import {
  getStreamingMediaPath,
  resolveMediaSource,
  type MediaSourceLease,
} from "@/utils/mediaSource";

const appDataPrefix = "appdata://";

async function resolveAppDataSource(value: string): Promise<string> {
  const relative = value.slice(appDataPrefix.length).replace(/\\/g, "/");
  if (
    !relative.trim() ||
    relative.startsWith("/") ||
    relative.includes(":") ||
    relative.includes("\0") ||
    relative.split("/").some((segment) => segment === "..")
  )
    throw new Error("资产链接无效");
  return assetManagerEngine.convertToAssetProtocol(
    relative,
    await assetManagerEngine.getAssetBasePath()
  );
}

/** 源切换与组件卸载时释放授权，过期的异步结果只释放、不覆盖当前媒体。 */
export function useMediaSource(source: MaybeRefOrGetter<string | undefined>) {
  const src = ref<string>();
  const error = ref<unknown>(null);
  const pending = ref(false);
  watch(
    () => toValue(source),
    async (value, _, onCleanup) => {
      let cancelled = false;
      let lease: MediaSourceLease | undefined;
      onCleanup(() => {
        cancelled = true;
        void lease?.release();
      });
      error.value = null;
      pending.value = false;
      const appData = value?.startsWith(appDataPrefix);
      if (!value || (!appData && getStreamingMediaPath(value) === null)) {
        src.value = value || undefined;
        return;
      }
      src.value = undefined;
      pending.value = true;
      try {
        const url = appData ? await resolveAppDataSource(value) : value;
        if (cancelled) return;
        lease = await resolveMediaSource(url);
        if (cancelled) {
          await lease.release();
        } else {
          src.value = lease.url;
        }
      } catch (cause) {
        if (!cancelled) error.value = cause;
      } finally {
        if (!cancelled) pending.value = false;
      }
    },
    { immediate: true }
  );
  return { src, error, pending };
}
