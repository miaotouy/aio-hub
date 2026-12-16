// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { inject, ref, watchEffect } from "vue";
import type { RichTextContext } from "@/shared/rich-text/types";
import {
  isResourceMedia,
  mediaLoadError,
  messageResourcesKey,
} from "../utils/messageResources";
import { resolveLocalPath } from "../utils/path-utils";

export function useMessageMedia(
  source: () => string,
  context: RichTextContext | null
) {
  const resources = inject(messageResourcesKey, undefined);
  const resolvedSrc = ref("");
  const error = ref("");
  watchEffect((onCleanup) => {
    const src = source();
    error.value = "";
    if (!resources || !isResourceMedia(src)) {
      resolvedSrc.value = resolveLocalPath(context?.resolveAsset?.(src) ?? src);
      return;
    }
    // Streaming can replace the source before its workspace lookup finishes.
    let active = true;
    onCleanup(() => {
      active = false;
    });
    resolvedSrc.value = "";
    void resources.mediaUrl(src).then(
      (url) => {
        if (active) resolvedSrc.value = url;
      },
      () => {
        if (active) error.value = mediaLoadError(src);
      }
    );
  });
  return { resolvedSrc, error };
}
