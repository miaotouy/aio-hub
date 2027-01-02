// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * AI API (aiapi.network) 预设模板
 */

import type { LlmPreset } from "../types";

// AI API (aiapi.network)
export const aiapiNetworkPreset: LlmPreset = {
  type: "openai",
  name: "AI API (aiapi.network)",
  description: "AI API (aiapi.network) - 一个 Key 调用多家模型（OpenAI 兼容）",
  defaultBaseUrl: "https://api.aiapi.network/v1",
  logoUrl: "/model-icons/aiapi-network.svg",
  links: [
    { label: "官网", url: "https://aiapi.network" },
    { label: "API Key", url: "https://aiapi.network/keys" },
    { label: "API 文档", url: "https://docs.aiapi.network" },
    { label: "价格页", url: "https://aiapi.network/pricing.md" },
  ],
  defaultModels: [
    {
      id: "glm-5.3-flash",
      name: "GLM-5.3-Flash",
      group: "GLM",
      provider: "zhipu",
      capabilities: {
        vision: true,
        toolUse: true,
        thinking: true,
        thinkingConfigType: "effort",
        reasoningEffortOptions: ["low", "high", "max"],
      },
    },
    {
      id: "glm-5.4",
      name: "GLM-5.4",
      group: "GLM",
      provider: "zhipu",
      capabilities: {
        vision: true,
        toolUse: true,
        thinking: true,
        thinkingConfigType: "effort",
        reasoningEffortOptions: ["low", "high", "max"],
      },
    },
  ],
};
