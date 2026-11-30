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
 * 内置 tokenizer 的构建期资产来源。
 *
 * Vite 插件使用该清单从 npm 包或仓库目录读取 tokenizer JSON，
 * 压缩后作为独立静态资产输出；运行时代码只保留对应 URL。
 */
export type BuiltinTokenizerAssetSource =
  { packageName: string } | { directory: string };

export const BUILTIN_TOKENIZER_ASSET_SOURCES = {
  gpt4o: { packageName: "@lenml/tokenizer-gpt4o" },
  gemini: { packageName: "@lenml/tokenizer-gemini" },
  deepseek: { directory: "src/shared/tokenizers/assets/deepseek" },
} as const satisfies Record<string, BuiltinTokenizerAssetSource>;

export type BuiltinTokenizerAssetId =
  keyof typeof BUILTIN_TOKENIZER_ASSET_SOURCES;
