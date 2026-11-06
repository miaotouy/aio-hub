// Copyright 2025-2026 miaotouy(Github@miaotouy)
// Licensed under the Apache License, Version 2.0.

import type { LlmAdapter } from "../types";
import { desktopLlmTransport } from "../../transports/desktop";
import { resolveCustomHeaders } from "../../../views/Settings/llm-service/config/customHeadersPresets";
import { executeMinimaxMusic } from "./executor";
export { buildMusicRequest, resolveMode } from "./executor";

export const minimaxMusicAdapter: LlmAdapter = {
  async chat() {
    return {
      content: "MiniMax Music 仅支持音乐和歌词生成，请在媒体工具中使用。",
    };
  },
  audio: (profile, options) =>
    executeMinimaxMusic(profile, options, {
      transport: desktopLlmTransport,
      resolveCustomHeaders,
    }),
};
