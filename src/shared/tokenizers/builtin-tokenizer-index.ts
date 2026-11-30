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
 * 内置 Tokenizer Profile 索引（纯数据）
 *
 * tokenizer 执行引擎由 `@lenml/tokenizers` 提供；模型数据由 Vite 在构建期
 * 压缩为独立 gzip 资产，只有首次使用对应 profile 时才读取和解压。
 *
 * 详见 docs/Plan/分词器资产注册表方案.md §14
 */

import type { BuiltinTokenizerEntry } from "./tokenizer-profile";

export const DEFAULT_TOKENIZER_ID = "gpt4o";

/** 存量模型、规则和工作台选择继续解析到现有资产。 */
export const LEGACY_TOKENIZER_ALIASES: Readonly<Record<string, string>> = {
  gpt4: DEFAULT_TOKENIZER_ID,
  claude: DEFAULT_TOKENIZER_ID,
  llama3_2: DEFAULT_TOKENIZER_ID,
  qwen3: DEFAULT_TOKENIZER_ID,
  deepseek_v3: "deepseek",
};

export const BUILTIN_TOKENIZERS: BuiltinTokenizerEntry[] = [
  {
    id: "gpt4o",
    name: "OpenAI / 通用估算",
    version: "1",
    description: "o200k_base 文本词表；其他模型默认借用此词表估算 Token",
    modelPatterns: [
      "^(?:gpt-5(?:[.-]|$)|gpt-4(?:o|\\.1|\\.5)(?:[.-]|$)|chatgpt-4o(?:[.-]|$)|o[134](?:[.-]|$))",
    ],
    source: {
      type: "bundled",
      assetId: "gpt4o",
    },
    confidence: "exact",
    license: "MIT",
    tags: ["openai", "o200k"],
    enabled: true,
  },
  {
    id: "gemini",
    name: "Gemini（近似）",
    version: "1",
    description: "基于 Gemma 公开词表估算 Gemini / Gemma / Veo 文本 Token",
    modelPatterns: ["^(gemini-|gemma|veo-)"],
    source: {
      type: "bundled",
      assetId: "gemini",
    },
    confidence: "close",
    license: "MIT",
    tags: ["google"],
    enabled: true,
  },
  {
    id: "deepseek",
    name: "DeepSeek V4.1",
    version: "4.1-Flash-1017",
    description:
      "DeepSeek 官方 V4.1-Flash-1017 词表，用于 DeepSeek 系列文本参考计数",
    modelPatterns: ["^deepseek-"],
    source: {
      type: "bundled",
      assetId: "deepseek",
    },
    confidence: "close",
    license: "MIT",
    homepage: "https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1017",
    tags: ["deepseek"],
    enabled: true,
  },
];

/**
 * 构造可序列化的内置 profile 列表。
 */
export function getSerializableBuiltinProfiles() {
  return BUILTIN_TOKENIZERS.map((profile) => ({ ...profile }));
}
