// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./realtime-subtitle-ocr.definition";
import type { ToolConfig } from "@/presentation/tools";
import type { DetachableComponentRegistration } from "@/types/detachable";
import { markRaw, ref } from "vue";
import { Subtitles } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(Subtitles),
  component: () => import("./RealtimeSubtitleOcr.vue"),
};

export const detachableComponents: Record<
  string,
  DetachableComponentRegistration
> = {
  "realtime-subtitle-ocr:monitor-box": {
    component: () => import("./components/MonitorBox.vue"),
    logicHook: () => ({
      props: ref({
        isDetached: true,
      }),
      listeners: {},
    }),
  },
};

export default {
  id: definition.id,
  toolConfig,
  detachableComponents,
} satisfies ToolPresentation;
