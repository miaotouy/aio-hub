// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, watch, type Ref } from "vue";
import { listen } from "@/platform/native/events";
import { assetManagerEngine } from "@/composables/useAssetManager";
import type { Asset } from "@/types/asset-management";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const errors = createModuleErrorHandler("llm-chat/attachment-asset");
const cards = new Map<string, Set<Ref<Asset>>>();
let subscription: Promise<(() => void) | void> | undefined;

// 同一窗口只订阅一次宿主事件，按资产 ID 更新当前显示的卡片。
function subscribe(id: string, card: Ref<Asset>) {
  const targets = cards.get(id) ?? new Set<Ref<Asset>>();
  cards.set(id, targets);
  targets.add(card);
  subscription ??= listen<Asset>("asset-updated", ({ payload }) => {
    cards.get(payload.id)?.forEach((target) => (target.value = payload));
  }).catch((error) => {
    errors.handle(error, {
      userMessage: "订阅附件更新失败",
      showToUser: false,
    });
  });
  return () => {
    targets.delete(card);
    if (!targets.size) cards.delete(id);
    if (!cards.size) {
      void subscription?.then((stop) => stop?.());
      subscription = undefined;
    }
  };
}

export function useAttachmentAsset(
  source: () => Asset,
  showTranscription: () => boolean
) {
  const asset = ref<Asset>(source());
  watch(
    [() => source().id, showTranscription],
    async ([id, enabled], _, onCleanup) => {
      asset.value = source();
      if (!enabled || !id) return;
      const initial = asset.value;
      const unsubscribe = subscribe(id, asset);
      let active = true;
      onCleanup(() => {
        active = false;
        unsubscribe();
      });
      try {
        const latest = await assetManagerEngine.getAssetById(id);
        // 读取期间卡片可能已被复用，或收到了更新的转写结果。
        if (active && latest && asset.value === initial) asset.value = latest;
      } catch (error) {
        errors.handle(error, {
          userMessage: "读取附件状态失败",
          showToUser: false,
        });
      }
    },
    { immediate: true }
  );
  watch(source, (next) => {
    if (
      next.metadata?.derived?.transcription?.path ||
      (next.metadata && !asset.value.metadata)
    ) {
      asset.value = next;
    }
  });
  return asset;
}
