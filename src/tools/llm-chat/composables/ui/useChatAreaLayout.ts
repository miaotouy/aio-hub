/* Copyright 2025-2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 */
import { computed } from "vue";
import { useTitleBarSlot } from "@/composables/useTitleBarSlot";
import { getBlendedBackgroundColor } from "@/composables/useThemeAppearance";
import { useChatSettings } from "../settings/useChatSettings";

export function useChatContentWidth() {
  const { settings } = useChatSettings();
  return computed(() => {
    if (!settings.value.uiPreferences.enableContentWidthLimit) {
      return {};
    }
    const maxWidth = settings.value.uiPreferences.contentMaxWidth ?? 800;
    return {
      width: "100%",
      maxWidth: `var(--chat-content-max-width, ${maxWidth}px)`,
      alignSelf: "center",
    };
  });
}

export function useChatTopbarLayout(hasAgent: () => boolean) {
  const { settings } = useChatSettings();
  const { target, availableWidth } = useTitleBarSlot();
  const inTitle = computed(
    () =>
      hasAgent() &&
      settings.value.uiPreferences.titleBarActions &&
      availableWidth.value >= 220
  );
  const modelInTitle = computed(
    () => inTitle.value && availableWidth.value >= 380
  );
  const chatHeaderStyle = computed(() => {
    const opacity = settings.value.uiPreferences.headerBackgroundOpacity ?? 0.7;
    const blur = settings.value.uiPreferences.headerBlurIntensity ?? 12;

    return {
      "--_topbar-opacity": opacity,
      "--_topbar-background": getBlendedBackgroundColor(
        "--card-bg-rgb",
        opacity
      ),
      "--_topbar-blur": `${blur}px`,
    };
  });

  return { target, inTitle, modelInTitle, chatHeaderStyle };
}
