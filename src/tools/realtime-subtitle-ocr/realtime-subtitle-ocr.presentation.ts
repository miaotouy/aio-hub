// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import type { DetachableComponentRegistration } from "@/types/detachable";
import { markRaw, ref } from "vue";
import { Subtitles } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "实时字幕OCR",
  path: "/realtime-subtitle-ocr",
  icon: markRaw(Subtitles),
  component: () => import("./RealtimeSubtitleOcr.vue"),
  description: "Windows 屏幕 / 本地视频字幕 OCR 识别工具",
  category: ["媒体工具"],
  version: "2.1.1",
  runMode: "any",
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
  id: "realtime-subtitle-ocr",
  toolConfig,
  detachableComponents,
} satisfies ToolPresentation;
