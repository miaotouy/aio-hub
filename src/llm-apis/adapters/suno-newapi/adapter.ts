// Copyright 2025-2026 miaotouy(Github@miaotouy)
// Licensed under the Apache License, Version 2.0.

import type { LlmAdapter } from "../types";
import { desktopLlmTransport } from "../../transports/desktop";
import { resolveCustomHeaders } from "../../../views/Settings/llm-service/config/customHeadersPresets";
import { executeSunoMusic } from "./executor";

export const sunoNewApiAdapter: LlmAdapter = {
  async chat() {
    return { content: "Suno 仅支持音乐生成，请在媒体工具中使用。" };
  },
  audio: (profile, options) =>
    executeSunoMusic(profile, options, {
      transport: desktopLlmTransport,
      resolveCustomHeaders,
    }),
};
